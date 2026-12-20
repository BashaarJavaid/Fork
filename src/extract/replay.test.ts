// T-24: replay on the bundled Refund window sample, with a stubbed model call.
//
// The sample's readings give three questions (tools.test.ts): Q1 day 0 premium discounted, Q2 day 0 standard
// discounted, Q3 day 30 standard not discounted. The contract here is a solo review that picked reading C
// ("premium overrides the discount exclusion"): Q1 approve, Q2 reject, Q3 approve.
//
// HAND CHECK for the new issue "All discounted transactions are excluded, including premium memberships."
// The constrained reading (NEW below): discounted → reject; else premium and day ≤ 45 → approve; else day ≤ 30 →
// approve; otherwise reject. (The approved behaviour is kept where the new text is silent: day 30 still counts.)
//   E1 day 0,  premium yes, discounted yes: approved "approve"; NEW hits rule 1 → reject.   CHANGED (approve → reject)
//   E2 day 0,  premium no,  discounted yes: approved "reject";  NEW hits rule 1 → reject.   unchanged
//   E3 day 30, premium no,  discounted no:  approved "approve"; rule 1 no, rule 2 no (not premium), rule 3 30 ≤ 30 → approve. unchanged
// So: 3 examples, 1 changed (E1: was approve, now reject), 2 unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueAnalysis } from "./job";
import type { CallModel } from "./job";
import { SAMPLES, descriptionAdf } from "./samples";
import type { FetchIssue } from "./sources";
import { REPLAY_MESSAGES, replayKey, replayViews, runReplay, startReplay, validateReplay } from "./replay";
import type { ReplayEvent, ReplayRecord } from "./replay";
import { startSession, submitAndAdvance } from "../resolvers/state";
import { memoryKv } from "../store/kv";
import { approveContract, reveal } from "../store/session";
import type { ContractRecord } from "../store/session";
import { compareBehavior } from "../tools/compare_behavior";

const OLD = "KAN-9";
const NEW_KEY = "KAN-10";
const NEW_TEXT = "All discounted transactions are excluded, including premium memberships.";
const NOW = new Date("2026-12-20T12:00:00Z");
const refund = SAMPLES.find((s) => s.id === "refund")!;
const silent = () => {};

const NEW_READING = {
  id: "A",
  title: "Discount exclusion applies to premium too",
  summary: "Discounted purchases are never refunded, premium or not. The day limits stay as approved.",
  rules: [
    { when: { input: "is_discounted", op: "eq", value: true }, then: "reject" },
    { when: { all: [{ input: "is_premium", op: "eq", value: true }, { input: "days_since_purchase", op: "le", value: 45 }] }, then: "approve" },
    { when: { input: "days_since_purchase", op: "le", value: 30 }, then: "approve" },
  ],
  otherwise: "reject",
  basis: [{ kind: "issue", quote: "including premium memberships" }],
};
const SUPPORTED = { supported: true, interpretation: NEW_READING };

type Issue = { summary: string; description: string; links?: string[] };
function jira(issues: Record<string, Issue | number>): FetchIssue & { calls: string[] } {
  const calls: string[] = [];
  const f: FetchIssue = async (key) => {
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
          description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: i.description }] }] },
          issuelinks: (i.links ?? []).map((k) => ({ outwardIssue: { key: k } })),
        },
      },
    };
  };
  return Object.assign(f, { calls });
}

function model(...answers: (unknown | Error)[]): CallModel & { calls: number; seen: string[] } {
  const self = Object.assign(
    async (_m: string, messages: { content: unknown }[]) => {
      const a = answers[Math.min(self.calls, answers.length - 1)];
      self.calls++;
      self.seen.push(messages.map((m) => String(m.content)).join("\n"));
      if (a instanceof Error) throw a;
      return { args: structuredClone(a) };
    },
    { calls: 0, seen: [] as string[] },
  );
  return self as unknown as CallModel & { calls: number; seen: string[] };
}

const site = (newText = NEW_TEXT, extra: Record<string, Issue | number> = {}) =>
  jira({
    [OLD]: { summary: refund.summary, description: refund.description, links: [NEW_KEY] },
    [NEW_KEY]: { summary: "Discount rule change", description: newText, links: [OLD] },
    ...extra,
  });

/** The refund sample analyzed from its bundle, reviewed solo as reading C, and approved: Q1 approve, Q2 reject, Q3 approve. */
async function approved() {
  const kv = memoryKv();
  const fetchIssue = async () => ({ status: 200, body: { key: OLD, fields: { summary: refund.summary, description: descriptionAdf(refund) } } });
  await enqueueAnalysis({ kv, fetchIssue, push: async () => {}, now: () => NOW, log: silent }, OLD, "alice");
  await startSession(kv, OLD, "alice", "solo");
  const answers = { Q1: "approve", Q2: "reject", Q3: "approve" };
  for (const seat of ["product", "engineering", "qa"] as const) await submitAndAdvance(kv, OLD, "alice", seat, answers);
  await reveal(kv, OLD, "alice");
  await approveContract(kv, OLD, "alice");
  return kv;
}

/** Starts the check as the resolver would, then delivers every pushed event to the consumer. */
async function check(kv: ReturnType<typeof memoryKv>, fetchIssue: FetchIssue, call: CallModel, at = NOW) {
  const pushed: ReplayEvent[] = [];
  const rec = await startReplay({ kv, fetchIssue, push: async (e) => void pushed.push(e), now: () => at, log: silent }, NEW_KEY, OLD, "bob");
  for (const e of pushed) await runReplay({ kv, call, now: () => at, log: silent }, e);
  return { rec, pushed, views: await replayViews({ kv, fetchIssue, now: at }, NEW_KEY) };
}

test("acceptance: the discount change flips exactly the approved example the hand check predicts", async () => {
  const kv = await approved();
  const c = (await kv.get<ContractRecord>(`contract:${OLD}`))!;
  assert.deepEqual(c.contract.examples.map((e) => e.outcome), ["approve", "reject", "approve"]);

  const m = model(SUPPORTED);
  const { rec, views } = await check(kv, site(), m);
  assert.equal(rec.status, "queued");
  assert.equal(m.calls, 1);
  assert.match(m.seen[0], /including premium memberships/);
  assert.match(m.seen[0], /days_since_purchase/);
  assert.equal(views.length, 1);
  const v = views[0];
  assert.equal(v.status, "done");
  assert.equal(v.otherKey, OLD);
  assert.equal(v.stale, false);
  assert.equal(v.from, "model");
  assert.equal(v.total, 3);
  assert.deepEqual(v.changed, [{ text: "Days since purchase 0, premium customer: yes, discounted purchase: yes", was: "approve", now: "reject" }]);
  assert.deepEqual(v.unchanged, [
    { text: "Days since purchase 0, premium customer: no, discounted purchase: yes", outcome: "reject" },
    { text: "Days since purchase 30, premium customer: no, discounted purchase: no", outcome: "approve" },
  ]);
});

test("cache: a second run makes no model call; a redelivered or late event does nothing", async () => {
  const kv = await approved();
  const m = model(SUPPORTED);
  const first = await check(kv, site(), m);
  assert.equal(m.calls, 1);

  // Redelivery of the same event after it finished: ignored, no call.
  await runReplay({ kv, call: m, log: silent }, first.pushed[0]);
  assert.equal(m.calls, 1);

  // Run again on unchanged text: answered from the cache in the resolver, nothing queued.
  const again = await check(kv, site(), m, new Date("2026-12-20T13:00:00Z"));
  assert.equal(again.rec.status, "done");
  assert.equal(again.rec.from, "cache");
  assert.equal(again.pushed.length, 0);
  assert.equal(m.calls, 1);
  assert.deepEqual(again.views[0].changed, first.views[0].changed);

  // A late event from an older run never overwrites the newer record.
  await runReplay({ kv, call: m, log: silent }, { ...first.pushed[0] });
  assert.equal(m.calls, 1);
  assert.equal((await kv.get<ReplayRecord>(replayKey(NEW_KEY, OLD)))!.startedAt, "2026-12-20T13:00:00.000Z");
});

test("a second click while the check is in flight returns the running check and queues nothing", async () => {
  const kv = await approved();
  const pushed: ReplayEvent[] = [];
  const deps = { kv, fetchIssue: site(), push: async (e: ReplayEvent) => void pushed.push(e), now: () => NOW, log: silent };
  await startReplay(deps, NEW_KEY, OLD, "bob");
  const second = await startReplay(deps, NEW_KEY, OLD, "carol");
  assert.equal(pushed.length, 1);
  assert.equal(second.by, "bob");
  assert.equal((await replayViews({ kv, fetchIssue: site(), now: NOW }, NEW_KEY))[0].status, "running");
});

test("vocabulary drift is rejected: unknown input, unknown outcome, wrong kind, out-of-range number, own vocabulary", () => {
  const v = refund.extraction.supported ? refund.extraction.vocabulary : null!;
  const src = [{ kind: "issue" as const, text: NEW_TEXT }];
  const withRule = (when: unknown, then = "reject") => ({ supported: true, interpretation: { ...NEW_READING, rules: [{ when, then }] } });
  const bad = [
    withRule({ input: "is_member", op: "eq", value: true }),
    withRule({ input: "is_discounted", op: "eq", value: true }, "partial_refund"),
    withRule({ input: "is_premium", op: "lt", value: 3 }),
    withRule({ input: "is_discounted", op: "eq", value: "yes" }),
    withRule({ input: "days_since_purchase", op: "le", value: 60 }, "approve"),
    { ...SUPPORTED, vocabulary: v },
    { supported: true, interpretation: "{\"id\":\"A\"}" },
    { supported: false },
  ];
  for (const raw of bad) {
    const r = validateReplay(raw, v, src);
    assert.equal(r.ok, false, JSON.stringify(raw).slice(0, 120));
  }
  const good = validateReplay(SUPPORTED, v, src);
  assert.ok(good.ok && good.value.supported && good.value.interpretation.rules.length === 3);
});

test("drift twice ends as failed with a plain message, after exactly one retry that carries the validator's errors", async () => {
  const kv = await approved();
  const drift = { supported: true, interpretation: { ...NEW_READING, rules: [{ when: { input: "is_member", op: "eq", value: true }, then: "reject" }] } };
  const m = model(drift, drift);
  const { views } = await check(kv, site(), m);
  assert.equal(m.calls, 2);
  assert.match(m.seen[1], /unknown input "is_member"/);
  assert.equal(views[0].status, "failed");
  assert.equal(views[0].message, REPLAY_MESSAGES.invalid);
});

test("unrelated text: the model's supported=false is shown as 'does not fit', never as a comparison", async () => {
  const kv = await approved();
  const m = model({ supported: false, reason: "The new issue is about the colour of the login button; no input of the refund contract describes it." });
  const { views } = await check(kv, site("Make the login button blue."), m);
  assert.equal(views[0].status, "unsupported");
  assert.match(views[0].message!, /login button/);
  assert.equal(views[0].changed, undefined);
});

test("quota: a 429 ends the check as failed with the hourly-budget message", async () => {
  const kv = await approved();
  const err = Object.assign(new Error("429 FORGE_LLMS_USAGE_QUOTA_EXCEEDED"), { status: 429 });
  const { views } = await check(kv, site(), model(err));
  assert.equal(views[0].status, "failed");
  assert.equal(views[0].message, REPLAY_MESSAGES.quota);
});

test("stale: editing either issue marks the result stale; approving the contract again sets it aside", async () => {
  const kv = await approved();
  await check(kv, site(), model(SUPPORTED));
  const edited = await replayViews({ kv, fetchIssue: site(NEW_TEXT + " Effective January."), now: NOW }, NEW_KEY);
  assert.equal(edited[0].stale, true);
  assert.equal(edited[0].status, "done");
  const c = (await kv.get<ContractRecord>(`contract:${OLD}`))!;
  await kv.set(`contract:${OLD}`, { ...c, approvedAt: "2026-12-21T00:00:00Z" });
  const reapproved = await replayViews({ kv, fetchIssue: site(), now: NOW }, NEW_KEY);
  assert.deepEqual(reapproved[0], { otherKey: OLD, status: "none", stale: true });
});

test("no linked issue with a contract, or one the user cannot open: nothing is offered and nothing starts", async () => {
  const kv = await approved();
  const unlinked = jira({ [NEW_KEY]: { summary: "x", description: NEW_TEXT }, [OLD]: { summary: "y", description: "z" } });
  assert.deepEqual(await replayViews({ kv, fetchIssue: unlinked }, NEW_KEY), []);
  await assert.rejects(startReplay({ kv, fetchIssue: unlinked, push: async () => {}, log: silent }, NEW_KEY, OLD, "bob"), { code: "not-linked" });

  const hidden = site(NEW_TEXT, { [OLD]: 404 });
  assert.deepEqual(await replayViews({ kv, fetchIssue: hidden }, NEW_KEY), []);
  await assert.rejects(startReplay({ kv, fetchIssue: hidden, push: async () => {}, log: silent }, NEW_KEY, OLD, "bob"), { code: "no-access" });

  const fresh = memoryKv();
  assert.deepEqual(await replayViews({ kv: fresh, fetchIssue: site() }, NEW_KEY), []);
  await assert.rejects(startReplay({ kv: fresh, fetchIssue: site(), push: async () => {}, log: silent }, NEW_KEY, OLD, "bob"), { code: "no-contract" });
  await assert.rejects(startReplay({ kv, fetchIssue: site(), push: async () => {}, log: silent }, NEW_KEY, "not a key", "bob"), { code: "bad-issue-key" });
});

test("the consumer never throws, even when storage fails", async () => {
  const kv = await approved();
  const pushed: ReplayEvent[] = [];
  await startReplay({ kv, fetchIssue: site(), push: async (e) => void pushed.push(e), now: () => NOW, log: silent }, NEW_KEY, OLD, "bob");
  const broken = { ...kv, get: async () => { throw new Error("storage down"); } };
  await runReplay({ kv: broken, call: model(SUPPORTED), log: silent }, pushed[0]);
});

// ---------- compare_behavior ----------

const tool = async (kv: ReturnType<typeof memoryKv>, fetchIssue: FetchIssue, a: unknown = OLD, b: unknown = NEW_KEY, who: string | undefined = "carol") =>
  JSON.parse(await compareBehavior({ kv, fetchIssue, now: NOW, log: silent }, a, b, who));

test("compare_behavior returns the panel's counts, in either key order, and never calls the model", async () => {
  const kv = await approved();
  const before = await tool(kv, site());
  assert.equal(before.status, "not-run");
  assert.match(before.message, /Fork panel/);

  const { views } = await check(kv, site(), model(SUPPORTED));
  const r = await tool(kv, site());
  assert.equal(r.status, "compared");
  assert.equal(r.issueKey, OLD);
  assert.equal(r.otherIssueKey, NEW_KEY);
  assert.equal(r.total, views[0].total);
  assert.equal(r.changedCount, views[0].changed!.length);
  assert.equal(r.unchangedCount, views[0].unchanged!.length);
  assert.deepEqual(r.changed, views[0].changed);
  assert.match(r.message, /1 of 3 approved examples change, 2 stay the same/);

  const swapped = await tool(kv, site(), NEW_KEY.toLowerCase(), OLD);
  assert.equal(swapped.status, "compared");
  assert.equal(swapped.issueKey, OLD);
});

test("compare_behavior refuses when either issue is unreadable, before reading anything stored", async () => {
  const kv = await approved();
  await check(kv, site(), model(SUPPORTED));
  for (const hidden of [OLD, NEW_KEY]) {
    const r = await tool(kv, site(NEW_TEXT, { [hidden]: 404 }));
    assert.equal(r.error, "no-access");
    assert.equal(r.issueKey, hidden);
    assert.equal(r.changed, undefined);
  }
  const throws: FetchIssue = async () => { throw new Error("asUser failed"); };
  assert.equal((await tool(kv, throws)).error, "consent-needed");
  assert.equal((await tool(kv, site(), "nope", NEW_KEY)).error, "bad-issue-key");
  assert.equal((await tool(kv, site(), OLD, OLD)).error, "same-issue");
  assert.equal((await tool(kv, site(), OLD, NEW_KEY, "")).error, "no-user");
  assert.equal((await tool(memoryKv(), site())).status, "no-contract");
});
