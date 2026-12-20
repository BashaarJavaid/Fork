// T-23: the agent and MCP tools on the bundled Refund window sample. Readings A–D give Q1 R/R/A/A, Q2 R/R/R/A, Q3 A/R/A/A.
import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueAnalysis } from "../extract/job";
import { SAMPLES, descriptionAdf } from "../extract/samples";
import { exportGherkin, startSession, submitAndAdvance } from "../resolvers/state";
import { memoryKv } from "../store/kv";
import { approveContract, claimSeat, resolve, reveal } from "../store/session";
import { CONSENT_HINT, approvedTestCases, behaviorContract, parseIssueKey, runTool, unresolvedExamples } from "./results";
import type { ReadIssue, ToolDeps } from "./results";

const KEY = "KAN-9";
const NOW = new Date("2026-12-20T12:00:00Z");
const refund = SAMPLES.find((s) => s.id === "refund")!;
const canSee: ReadIssue = async () => ({ status: 200, summary: refund.summary });
const tools = { contract: behaviorContract, unresolved: unresolvedExamples, tests: approvedTestCases };

type Kv = ReturnType<typeof memoryKv>;
const deps = (kv: Kv, readIssue: ReadIssue = canSee): ToolDeps => ({ kv, readIssue, now: NOW, log: () => {} });
async function call(kv: Kv, which: keyof typeof tools, accountId = "carol", key: unknown = KEY, readIssue: ReadIssue = canSee) {
  return JSON.parse(await runTool(deps(kv, readIssue), which, key, accountId, tools[which]));
}

async function analyzed() {
  const kv = memoryKv();
  const fetchIssue = async () => ({ status: 200, body: { key: KEY, fields: { summary: refund.summary, description: descriptionAdf(refund) } } });
  await enqueueAnalysis({ kv, fetchIssue, push: async () => {}, now: () => NOW, log: () => {} }, KEY, "alice");
  return kv;
}

/** Product answers as reading A, QA as reading C: they disagree on Q1 only. */
async function revealed() {
  const kv = await analyzed();
  await startSession(kv, KEY, "alice", "team");
  await claimSeat(kv, KEY, "alice", "product");
  await claimSeat(kv, KEY, "john", "qa");
  await submitAndAdvance(kv, KEY, "alice", "product", { Q1: "reject", Q2: "reject", Q3: "approve" });
  await submitAndAdvance(kv, KEY, "john", "qa", { Q1: "approve", Q2: "reject", Q3: "approve" });
  await reveal(kv, KEY, "alice");
  return kv;
}

async function approved() {
  const kv = await revealed();
  await resolve(kv, KEY, "john", { questionId: "Q1", outcome: "reject", note: "Discount exclusion wins." });
  await approveContract(kv, KEY, "alice");
  return kv;
}

test("issue key hygiene: trimmed, uppercased, shape-checked before any Jira call", async () => {
  assert.equal(parseIssueKey("  kan-9 "), "KAN-9");
  for (const bad of [undefined, 7, "", "KAN", "KAN-", "9-KAN", "KAN 9", "../KAN-9"]) assert.equal(parseIssueKey(bad), null);
  let reads = 0;
  const r = await call(memoryKv(), "contract", "carol", "not a key", async () => (reads++, { status: 200 }));
  assert.equal(r.error, "bad-issue-key");
  assert.ok(r.hint);
  assert.equal(reads, 0);
});

test("no access, unknown issue, consent failure, Jira down, no user: error results for every tool, nothing stored leaks", async () => {
  const kv = await approved();
  for (const which of Object.keys(tools) as (keyof typeof tools)[]) {
    for (const status of [404, 403]) {
      const r = await call(kv, which, "mallory", KEY, async () => ({ status }));
      assert.equal(r.error, "no-access");
      assert.deepEqual(Object.keys(r).sort(), ["error", "hint", "issueKey"]);
    }
    const thrown = await call(kv, which, "carol", KEY, async () => { throw new Error("no consent"); });
    assert.deepEqual(thrown, { error: "consent-needed", issueKey: KEY, hint: CONSENT_HINT });
    assert.match(CONSENT_HINT, /Fork panel once and click Allow access/);
    assert.equal((await call(kv, which, "carol", KEY, async () => ({ status: 401 }))).error, "consent-needed");
    assert.equal((await call(kv, which, "carol", KEY, async () => ({ status: 503 }))).error, "jira-unavailable");
    assert.equal((await call(kv, which, "")).error, "no-user");
  }
});

test("nothing analyzed: every tool says so plainly", async () => {
  const kv = memoryKv();
  const c = await call(kv, "contract");
  assert.equal(c.status, "not-analyzed");
  assert.match(c.message, /No behaviour contract for KAN-9/);
  assert.equal(c.summary, refund.summary);
  assert.equal((await call(kv, "unresolved")).status, "not-analyzed");
  assert.equal((await call(kv, "tests")).status, "not-analyzed");
});

test("analyzed, no review: no contract; the open questions with each reading's outcome", async () => {
  const kv = await analyzed();
  assert.equal((await call(kv, "contract")).status, "analyzed");
  const u = await call(kv, "unresolved");
  assert.equal(u.status, "analyzed");
  assert.equal(u.review, "none");
  assert.deepEqual(u.open.map((q: { id: string }) => q.id), ["Q1", "Q2", "Q3"]);
  assert.deepEqual(u.open[0].readings, { A: "reject", B: "reject", C: "approve", D: "approve" });
  assert.equal(u.open[0].text, "Days since purchase 0, premium customer: yes, discounted purchase: yes");
  assert.equal(u.open[0].values.days_since_purchase, 0);
});

test("mid-vote: questions and reading outcomes, never any seat's answers (not even the caller's own)", async () => {
  const kv = await analyzed();
  await startSession(kv, KEY, "alice", "team");
  await claimSeat(kv, KEY, "alice", "product");
  // A distinctive answer set no reading gives, so a leak would be visible in the serialised result.
  await submitAndAdvance(kv, KEY, "alice", "product", { Q1: "approve", Q2: "approve", Q3: "reject" });
  for (const who of ["alice", "carol"]) {
    const raw = await runTool(deps(kv), "u", KEY, who, unresolvedExamples);
    const u = JSON.parse(raw);
    assert.equal(u.status, "review-open");
    assert.equal(u.review, "voting");
    assert.equal(u.open.length, 3);
    assert.equal(u.settled, undefined);
    for (const banned of ['"seats"', '"answers"', '"submitted"', "alice", '"agreement"', '"matches"', '"decisions"', '"settled"']) assert.ok(!raw.includes(banned), banned);
    const c = await runTool(deps(kv), "c", KEY, who, behaviorContract);
    assert.equal(JSON.parse(c).status, "review-open");
    for (const banned of ['"answers"', "alice", '"seats"', '"examples"']) assert.ok(!c.includes(banned), banned);
  }
});

test("revealed: Q2 and Q3 settled as agreed, Q1 open; then Q1 resolved shows as settled with its note", async () => {
  const kv = await revealed();
  let u = await call(kv, "unresolved");
  assert.equal(u.status, "review-revealed");
  assert.deepEqual(u.open.map((q: { id: string }) => q.id), ["Q1"]);
  assert.deepEqual(u.settled.map((q: { id: string; outcome: string; how: string }) => [q.id, q.outcome, q.how]), [["Q2", "reject", "agreed"], ["Q3", "approve", "agreed"]]);
  assert.match(u.message, /2 of 3 questions settled, 1 open/);
  assert.ok(!JSON.stringify(u).includes("john"));
  assert.equal((await call(kv, "contract")).status, "review-revealed");

  await resolve(kv, KEY, "john", { questionId: "Q1", outcome: "reject", note: "Discount exclusion wins." });
  u = await call(kv, "unresolved");
  assert.deepEqual(u.open, []);
  assert.deepEqual(u.settled[0], { id: "Q1", text: "Days since purchase 0, premium customer: yes, discounted purchase: yes", values: u.settled[0].values, outcome: "reject", how: "resolved", note: "Discount exclusion wins." });
});

test("approved contract: vocabulary, examples in plain words and raw values, outcome, how, note, approval time", async () => {
  const kv = await approved();
  const c = await call(kv, "contract");
  assert.equal(c.status, "approved");
  assert.equal(c.textChanged, false);
  assert.ok(c.approvedAt);
  assert.match(c.textNote, /analyzes the issue again/);
  assert.deepEqual(c.outcomes, ["approve", "reject"]);
  assert.deepEqual(c.inputs.map((i: { name: string }) => i.name), ["days_since_purchase", "is_premium", "is_discounted"]);
  assert.deepEqual(c.examples[0], {
    n: 1,
    text: "Days since purchase 0, premium customer: yes, discounted purchase: yes",
    values: { days_since_purchase: 0, is_premium: true, is_discounted: true },
    outcome: "reject",
    how: "resolved",
    note: "Discount exclusion wins.",
  });
  assert.equal(c.examples.length, 3);
  assert.equal(c.approvedBy, undefined);
  assert.equal((await call(kv, "unresolved")).status, "resolved");
});

test("get_approved_test_cases is exactly the panel's Gherkin export", async () => {
  const kv = await approved();
  const t = await call(kv, "tests", "carol", " kan-9 ");
  assert.equal(t.status, "approved");
  assert.equal(t.gherkin, await exportGherkin(kv, KEY));
});

test("text changed after approval: flagged in the contract and the test cases", async () => {
  const kv = await approved();
  const job = (await kv.get<Record<string, unknown>>(`job:${KEY}`))!;
  await kv.set(`job:${KEY}`, { ...job, hash: "edited" });
  const c = await call(kv, "contract");
  assert.equal(c.textChanged, true);
  assert.match(c.message, /^WARNING: the ticket text changed/);
  const t = await call(kv, "tests");
  assert.equal(t.textChanged, true);
  assert.match(t.message, /^WARNING/);
});

test("results stay small", async () => {
  const kv = await approved();
  for (const which of Object.keys(tools) as (keyof typeof tools)[]) {
    assert.ok((await runTool(deps(kv), which, KEY, "carol", tools[which])).length < 8_000);
  }
});
