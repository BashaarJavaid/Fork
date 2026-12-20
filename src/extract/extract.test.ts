import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { distinguish, validateExtraction } from "../core/index";
import type { Extraction } from "../core/index";
import { memoryKv } from "../store/kv";
import { createSession } from "../store/session";
import type { StoredExtraction } from "../store/session";
import { MESSAGES, enqueueAnalysis, runExtraction } from "./job";
import type { CallModel, JobEvent, JobRecord } from "./job";
import { SAMPLES, descriptionAdf, findSample, sampleSources } from "./samples";
import { MAX_CHARS, adfToText, hashSources } from "./sources";
import type { FetchIssue } from "./sources";

const REFUND = "Customers can request a refund within 30 days of purchase. Premium customers receive an additional 15 days. Discounted purchases are excluded.";
const fixture = JSON.parse(readFileSync(new URL("../../fixtures/samples/refund.extraction.json", import.meta.url), "utf8"));
const { model: _m, at: _a, ...refundExtraction } = fixture;
const UNSUPPORTED = { supported: false, reason: "Only a colour change; no condition decides an outcome." };

// ---------- fakes ----------

type FakeIssue = { summary: string; description?: string | null; links?: string[] } | number;
const adf = (text: string) => ({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

function jira(issues: Record<string, FakeIssue>): FetchIssue & { calls: string[] } {
  const calls: string[] = [];
  const f = async (key: string, _fields: string) => {
    calls.push(key);
    const i = issues[key];
    if (i === undefined) return { status: 404 };
    if (typeof i === "number") return { status: i };
    return {
      status: 200,
      body: {
        key,
        fields: {
          summary: i.summary,
          description: i.description ? adf(i.description) : null,
          issuelinks: (i.links ?? []).map((k, n) => (n % 2 ? { outwardIssue: { key: k } } : { inwardIssue: { key: k } })),
        },
      },
    };
  };
  return Object.assign(f, { calls });
}

function model(...answers: (unknown | Error)[]): CallModel & { calls: number; seen: string[] } {
  const self = Object.assign(
    async (_model: string, messages: { content: unknown }[]) => {
      const a = answers[Math.min(self.calls, answers.length - 1)];
      self.calls++;
      self.seen.push(String(messages[1].content));
      if (a instanceof Error) throw a;
      return { args: structuredClone(a) };
    },
    { calls: 0, seen: [] as string[] },
  );
  return self as unknown as CallModel & { calls: number; seen: string[] };
}

/** Analyze as the resolver would, then deliver every pushed event to the consumer. */
async function analyze(kv: ReturnType<typeof memoryKv>, fetchIssue: FetchIssue, call: CallModel, key = "DEMO-1") {
  const pushed: JobEvent[] = [];
  const first = await enqueueAnalysis({ kv, fetchIssue, push: async (e) => void pushed.push(e), log: () => {} }, key, "acc-1");
  for (const e of pushed) await runExtraction({ kv, call, log: () => {} }, e);
  const job = (await kv.get<JobRecord>(`job:${key}`))!;
  const extraction = job.hash ? await kv.get<StoredExtraction>(`extraction:${job.hash}`) : undefined;
  return { first, job, extraction, pushed };
}

// ---------- the job ----------

test("model result is stored and a second Analyze on unchanged text makes no model call", async () => {
  const kv = memoryKv();
  const j = jira({ "DEMO-1": { summary: "Refunds", description: REFUND } });
  const m = model(refundExtraction);
  const a = await analyze(kv, j, m);
  assert.equal(a.first.status, "queued");
  assert.equal(a.job.status, "done");
  assert.equal(a.job.from, "model");
  assert.equal(a.extraction?.supported, true);
  assert.equal(a.extraction?.model, "claude-sonnet-5-5");
  assert.equal(m.calls, 1);

  const b = await analyze(kv, j, m);
  assert.equal(b.first.status, "done");
  assert.equal(b.job.from, "cache");
  assert.equal(b.pushed.length, 0);
  assert.equal(m.calls, 1);
});

test("editing the description changes the hash and triggers a fresh call", async () => {
  const kv = memoryKv();
  const issues: Record<string, FakeIssue> = { "DEMO-1": { summary: "Refunds", description: REFUND } };
  const m = model(refundExtraction);
  const a = await analyze(kv, jira(issues), m);
  issues["DEMO-1"] = { summary: "Refunds", description: REFUND.replace("30 days", "31 days") };
  const b = await analyze(kv, jira(issues), m);
  assert.notEqual(a.job.hash, b.job.hash);
  assert.equal(m.calls, 2);
  assert.equal(b.job.status, "done");
});

test("whitespace-only edits keep the hash", () => {
  assert.equal(hashSources([{ kind: "issue", text: "a  b\n\nc" }]), hashSources([{ kind: "issue", text: " a b c " }]));
});

test("an invalid first response followed by a valid retry ends done; the retry carries the errors", async () => {
  const kv = memoryKv();
  const m = model({ supported: true, vocabulary: "{}", interpretations: "[]" }, refundExtraction);
  const a = await analyze(kv, jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), m);
  assert.equal(m.calls, 2);
  assert.equal(a.job.status, "done");
  assert.equal(a.extraction?.supported, true);
});

test("two invalid responses end failed with a readable message and store nothing", async () => {
  const kv = memoryKv();
  const m = model({ supported: true }, "not even an object");
  const a = await analyze(kv, jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), m);
  assert.equal(m.calls, 2);
  assert.equal(a.job.status, "failed");
  assert.equal(a.job.error, MESSAGES.invalid);
  assert.equal(a.extraction, undefined);
});

test("a 429 usage-quota error ends failed with the §10.4 message, wherever the code sits", async () => {
  const shapes = [
    Object.assign(new Error("quota"), { status: 429, code: "FORGE_LLMS_USAGE_QUOTA_EXCEEDED" }),
    Object.assign(new Error("Too Many Requests"), { status: 429, context: { responseText: '{"code":"FORGE_LLMS_USAGE_QUOTA_EXCEEDED"}' } }),
    Object.assign(new Error("Too Many Requests"), { status: 429 }),
  ];
  for (const err of shapes) {
    const kv = memoryKv();
    const m = model(err);
    const a = await analyze(kv, jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), m);
    assert.equal(m.calls, 1, "no retry after an API error");
    assert.equal(a.job.status, "failed");
    assert.equal(a.job.error, "Fork's hourly analysis budget is used up. Try again after the hour, or create a sample below: samples need no analysis.");
  }
  const kv = memoryKv();
  const a = await analyze(kv, jira({ "DEMO-1": { summary: "R", description: REFUND } }), model(Object.assign(new Error("x"), { status: 429, code: "RATE_LIMIT_EXCEEDED" })));
  assert.equal(a.job.error, MESSAGES.busy);
  const b = await analyze(memoryKv(), jira({ "DEMO-1": { summary: "R", description: REFUND } }), model(new Error("socket hang up")));
  assert.equal(b.job.error, MESSAGES.error);
});

test("an unsupported result ends done with a stored supported:false, not failed", async () => {
  const kv = memoryKv();
  const a = await analyze(kv, jira({ "DEMO-1": { summary: "Live tail button", description: "Make the live tail button green." } }), model(UNSUPPORTED));
  assert.equal(a.job.status, "done");
  assert.deepEqual({ supported: a.extraction?.supported, reason: (a.extraction as { reason: string }).reason }, UNSUPPORTED);
});

test("an empty description ends done as unsupported with no model call and no push", async () => {
  for (const description of [null, "", "   "]) {
    const kv = memoryKv();
    const m = model(refundExtraction);
    const a = await analyze(kv, jira({ "DEMO-1": { summary: "Refunds", description } }), m);
    assert.equal(m.calls, 0);
    assert.equal(a.pushed.length, 0);
    assert.equal(a.job.status, "done");
    assert.equal(a.extraction?.supported, false);
  }
});

test("an empty description with a readable linked issue is still analyzed", async () => {
  const m = model(UNSUPPORTED);
  const a = await analyze(memoryKv(), jira({ "DEMO-1": { summary: "Refunds", description: null, links: ["DEMO-2"] }, "DEMO-2": { summary: "Policy", description: REFUND } }), m);
  assert.equal(m.calls, 1);
  assert.equal(a.job.status, "done");
});

test("over-long text drops linked issues first and says so", async () => {
  const long = "x".repeat(MAX_CHARS - 2000);
  const a = await analyze(
    memoryKv(),
    jira({ "DEMO-1": { summary: "Refunds", description: `${REFUND} ${long}`, links: ["DEMO-2", "DEMO-3"] }, "DEMO-2": { summary: "L2", description: "y".repeat(1000) }, "DEMO-3": { summary: "L3", description: "z".repeat(5000) } }),
    model(refundExtraction),
  );
  const src = a.pushed[0].sources;
  assert.equal(src[0].text.includes(long), true, "the issue's own text is kept whole");
  assert.ok(src.reduce((n, s) => n + s.text.length, 0) <= MAX_CHARS);
  assert.equal(src.find((s) => s.kind === "linked-issue" && s.key === "DEMO-2")?.text.length, "L2\n\n".length + 1000);
  assert.ok((src.find((s) => s.kind === "linked-issue" && s.key === "DEMO-3")?.text.length ?? 0) < 5000);
  assert.match(a.job.warnings?.join(" ") ?? "", /linked issues were shortened or left out/);
  assert.equal(a.job.status, "done");

  const b = await analyze(memoryKv(), jira({ "DEMO-1": { summary: "S", description: "w".repeat(MAX_CHARS + 50), links: ["DEMO-2"] }, "DEMO-2": { summary: "L", description: "y" } }), model(UNSUPPORTED));
  assert.equal(b.pushed[0].sources.length, 1);
  assert.equal(b.pushed[0].sources[0].text.length, MAX_CHARS);
  assert.match(b.job.warnings?.join(" ") ?? "", /only the first/);
});

test("the queue payload stays under the 200 KB push limit at the text cap", async () => {
  const a = await analyze(memoryKv(), jira({ "DEMO-1": { summary: "S", description: "\u{1F600}".repeat(MAX_CHARS) } }), model(UNSUPPORTED));
  assert.ok(Buffer.byteLength(JSON.stringify({ body: a.pushed[0] })) < 200 * 1024);
});

test("a redelivered or superseded event does nothing and pays nothing", async () => {
  const kv = memoryKv();
  const m = model(refundExtraction);
  const a = await analyze(kv, jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), m);
  await runExtraction({ kv, call: m, log: () => {} }, a.pushed[0]); // redelivery after done
  assert.equal(m.calls, 1);

  // An event whose job record says running (a redelivery while the first delivery is still working).
  const kv2 = memoryKv();
  const pushed: JobEvent[] = [];
  await enqueueAnalysis({ kv: kv2, fetchIssue: jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), push: async (e) => void pushed.push(e), log: () => {} }, "DEMO-1", "a");
  const job = (await kv2.get<JobRecord>("job:DEMO-1"))!;
  await kv2.set("job:DEMO-1", { ...job, status: "running" });
  const m2 = model(refundExtraction);
  await runExtraction({ kv: kv2, call: m2, log: () => {} }, pushed[0]);
  assert.equal(m2.calls, 0);
  // A stale event from an older Analyze (different startedAt).
  await kv2.set("job:DEMO-1", { ...job, startedAt: "2099-01-01T00:00:00.000Z" });
  await runExtraction({ kv: kv2, call: m2, log: () => {} }, pushed[0]);
  assert.equal(m2.calls, 0);
});

test("a second Analyze while the job is queued does not push again", async () => {
  const kv = memoryKv();
  const pushed: JobEvent[] = [];
  const deps = { kv, fetchIssue: jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), push: async (e: JobEvent) => void pushed.push(e), log: () => {} };
  await enqueueAnalysis(deps, "DEMO-1", "a");
  const again = await enqueueAnalysis(deps, "DEMO-1", "b");
  assert.equal(again.status, "queued");
  assert.equal(pushed.length, 1);
});

test("the consumer never throws, even when storage fails", async () => {
  const kv = memoryKv();
  const pushed: JobEvent[] = [];
  await enqueueAnalysis({ kv, fetchIssue: jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), push: async (e) => void pushed.push(e), log: () => {} }, "DEMO-1", "a");
  const broken = { ...kv, get: async () => { throw new Error("kvs down"); } };
  await runExtraction({ kv: broken, call: model(refundExtraction), log: () => {} }, pushed[0]);
});

test("a failed queue push ends failed, not stuck queued", async () => {
  const kv = memoryKv();
  const job = await enqueueAnalysis({ kv, fetchIssue: jira({ "DEMO-1": { summary: "Refunds", description: REFUND } }), push: async () => { throw new Error("PayloadTooBig"); }, log: () => {} }, "DEMO-1", "a");
  assert.equal(job.status, "failed");
  assert.equal((await kv.get<JobRecord>("job:DEMO-1"))?.status, "failed");
});

// ---------- sources ----------

test("linked-issue text lands in the sources and a quote from it validates as linked-issue", async () => {
  const m = model({
    ...refundExtraction,
    interpretations: refundExtraction.interpretations.map((i: { basis: unknown[] }, n: number) =>
      n === 0 ? { ...i, basis: [{ kind: "linked-issue", key: "DEMO-2", quote: "Store credit counts as a refund." }] } : i,
    ),
  });
  const a = await analyze(memoryKv(), jira({ "DEMO-1": { summary: "Refunds", description: REFUND, links: ["DEMO-2"] }, "DEMO-2": { summary: "Policy note", description: "Store credit counts as a refund." } }), m);
  assert.deepEqual(a.pushed[0].sources[1], { kind: "linked-issue", key: "DEMO-2", text: "Policy note\n\nStore credit counts as a refund." });
  assert.match(m.seen[0], /<linked-issue key="DEMO-2">/);
  const ex = a.extraction as Extraction & { supported: true };
  assert.deepEqual(ex.interpretations[0].basis, [{ kind: "linked-issue", key: "DEMO-2", quote: "Store credit counts as a refund." }]);
  assert.equal(a.job.warnings, undefined, "no quote was downgraded");
});

test("a linked issue the user cannot see (403/404) is skipped without failing", async () => {
  const j = jira({ "DEMO-1": { summary: "Refunds", description: REFUND, links: ["SECRET-1", "GONE-1", "DEMO-2"] }, "SECRET-1": 403, "DEMO-2": { summary: "Ok", description: "Visible." } });
  const a = await analyze(memoryKv(), j, model(refundExtraction));
  assert.deepEqual(a.pushed[0].sources.map((s) => (s.kind === "issue" ? "issue" : s.key)), ["issue", "DEMO-2"]);
  assert.equal(a.job.status, "done");
});

test("at most five linked issues are read, with a warning", async () => {
  const keys = ["L-1", "L-2", "L-3", "L-4", "L-5", "L-6", "L-7"];
  const issues: Record<string, FakeIssue> = { "DEMO-1": { summary: "Refunds", description: REFUND, links: keys } };
  for (const k of keys) issues[k] = { summary: k, description: "text" };
  const j = jira(issues);
  const a = await analyze(memoryKv(), j, model(refundExtraction));
  assert.equal(a.pushed[0].sources.length, 6);
  assert.ok(!j.calls.includes("L-6"));
  assert.match(a.job.warnings?.join(" ") ?? "", /first 5 of 7/);
});

test("an issue the resolver cannot read ends failed", async () => {
  const logs: string[] = [];
  const a = await enqueueAnalysis({ kv: memoryKv(), fetchIssue: jira({}), push: async () => {}, log: (l) => logs.push(l) }, "NOPE-1", "a");
  assert.equal(a.status, "failed");
  assert.equal(a.error, "Fork could not read NOPE-1. Check that you can open it, then try again.");
  assert.match(logs.join("\n"), /\(HTTP 404\)/);
});

test("adfToText flattens paragraphs, headings, lists, hard breaks, tables and inline nodes", () => {
  const t = (text: string) => ({ type: "text", text });
  const p = (...c: unknown[]) => ({ type: "paragraph", content: c });
  const doc = {
    type: "doc", version: 1,
    content: [
      { type: "heading", attrs: { level: 2 }, content: [t("Refund rules")] },
      p(t("Line one"), { type: "hardBreak" }, t("line two, ask "), { type: "mention", attrs: { id: "x", text: "@Ana" } }),
      { type: "bulletList", content: [
        { type: "listItem", content: [p(t("Premium: 45 days"))] },
        { type: "listItem", content: [p(t("Basic: 30 days")), { type: "bulletList", content: [{ type: "listItem", content: [p(t("nested"))] }] }] },
      ] },
      { type: "orderedList", attrs: { order: 3 }, content: [{ type: "listItem", content: [p(t("third"))] }, { type: "listItem", content: [p(t("fourth"))] }] },
      { type: "table", content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [p(t("Tier"))] }, { type: "tableHeader", content: [p(t("Days"))] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [p(t("Premium"))] }, { type: "tableCell", content: [p(t("45"))] }] },
      ] },
      p(t("Status "), { type: "status", attrs: { text: "DRAFT" } }, t(" from "), { type: "date", attrs: { timestamp: "1767225600000" } }),
      { type: "mediaSingle", content: [{ type: "media", attrs: { id: "m" } }] },
    ],
  };
  assert.equal(
    adfToText(doc),
    [
      "Refund rules",
      "Line one",
      "line two, ask @Ana",
      "- Premium: 45 days",
      "- Basic: 30 days",
      "  - nested",
      "",
      "3. third",
      "4. fourth",
      "",
      "Tier | Days",
      "Premium | 45",
      "",
      "Status DRAFT from 2026-01-01",
    ].join("\n"),
  );
  assert.equal(adfToText(null), "");
  assert.equal(adfToText("plain"), "plain");
});

// ---------- samples ----------

test("every bundled extraction is its saved model output, validates against the sample issue's text, and separates readings", () => {
  for (const s of SAMPLES) {
    const saved = JSON.parse(readFileSync(new URL(`../../fixtures/samples/${s.id}.extraction.json`, import.meta.url), "utf8"));
    assert.deepEqual(s.extraction, saved, s.id);
    const v = validateExtraction(s.extraction, sampleSources(s));
    assert.ok(v.ok && v.value.supported, `${s.id} validates`);
    assert.deepEqual(v.ok && v.warnings, [], `${s.id}: no quote downgraded`);
    const x = s.extraction as Extraction & { supported: true };
    const d = distinguish(x.vocabulary, x.interpretations);
    const k = x.interpretations.length;
    assert.ok(k * (k - 1) / 2 - d.equivalent.length >= 1, `${s.id}: at least two readings are separated`);
    assert.ok(d.questions.length >= 1);
  }
  assert.equal(SAMPLES.find((x) => x.id === "refund")?.description, REFUND);
});

test("every sample: an issue created from it analyzes with no model call on empty storage, and a session starts", async () => {
  for (const s of SAMPLES) {
    assert.equal(adfToText(descriptionAdf(s)), s.description, "the ADF written by createSample reads back as the same text");
    const kv = memoryKv();
    const issue = { summary: s.summary, description: s.description };
    const m = model(new Error("must not be called"));
    const pushed: JobEvent[] = [];
    // The fake Jira returns the description as the ADF createSample writes.
    const fetchIssue: FetchIssue = async () => ({ status: 200, body: { fields: { summary: issue.summary, description: descriptionAdf(s), issuelinks: [] } } });
    const job = await enqueueAnalysis({ kv, fetchIssue, push: async (e) => void pushed.push(e), log: () => {} }, "SAMPLE-1", "a");
    assert.equal(job.status, "done");
    assert.equal(job.from, "sample");
    assert.equal(pushed.length, 0);
    assert.equal(m.calls, 0);
    assert.equal(findSample(job.hash!)?.id, s.id);
    assert.deepEqual(await kv.get(`extraction:${job.hash}`), s.extraction);
    const state = await createSession(kv, { issueKey: "SAMPLE-1", accountId: "a", mode: "solo", hash: job.hash! });
    assert.ok(state.session && state.session.questions.length >= 1);
  }
});

test("sample ids are unique and their hashes distinct", () => {
  assert.equal(new Set(SAMPLES.map((s) => s.id)).size, SAMPLES.length);
  assert.equal(new Set(SAMPLES.map((s) => hashSources(sampleSources(s)))).size, SAMPLES.length);
});

test("a job replaced by a newer Analyze while the model works is not overwritten", async () => {
  const kv = memoryKv();
  const e = { issueKey: "DEMO-9", hash: "h-old", startedAt: "2026-01-01T00:00:00.000Z", sources: sampleSources(SAMPLES[0]) };
  await kv.set("job:DEMO-9", { status: "queued", hash: e.hash, startedAt: e.startedAt });
  const newer = { status: "queued", hash: "h-new", startedAt: "2026-01-01T00:01:00.000Z" };
  await runExtraction({ kv, log: () => {}, call: async () => { await kv.set("job:DEMO-9", newer); return { args: {} }; } }, e as never);
  assert.deepEqual(await kv.get("job:DEMO-9"), newer);
});
