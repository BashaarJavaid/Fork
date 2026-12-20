// T-22: resolve, approve, contract view logic and Gherkin export, on the bundled Refund window sample.
import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueAnalysis } from "../extract/job";
import { SAMPLES, descriptionAdf } from "../extract/samples";
import { memoryKv } from "../store/kv";
import { Refusal, approveContract, claimSeat, resolve, reveal } from "../store/session";
import {
  MCP_ENDPOINT_HINT, NOTE_MAX as PANEL_NOTE_MAX, contractReadingsLine, exampleLine, openQuestions, textChangedSinceApproval,
} from "../frontend/contractText";
import { BadRequest, NOTE_MAX, buildState, contractGherkin, exportGherkin, parseResolve, startSession, submitAndAdvance } from "./state";

const KEY = "KAN-9";
const NOW = new Date("2026-12-20T12:00:00Z");
const refund = SAMPLES.find((s) => s.id === "refund")!;

async function analyzed() {
  const kv = memoryKv();
  const fetchIssue = async () => ({ status: 200, body: { key: KEY, fields: { summary: refund.summary, description: descriptionAdf(refund) } } });
  await enqueueAnalysis({ kv, fetchIssue, push: async () => {}, now: () => NOW, log: () => {} }, KEY, "alice");
  return kv;
}

/** Answers as one reading would give them: each question's outcome under that reading. */
async function readingAnswers(kv: ReturnType<typeof memoryKv>, id: string) {
  const st = await buildState(kv, KEY, "alice", NOW);
  return Object.fromEntries(st.session!.questions.map((q) => [q.id, q.outcomes[id]]));
}

test("payload check: resolve", () => {
  assert.deepEqual(parseResolve({ questionId: "Q1", outcome: "reject", note: "  why  " }), { questionId: "Q1", outcome: "reject", note: "why" });
  assert.deepEqual(parseResolve({ questionId: "Q1", outcome: "reject" }), { questionId: "Q1", outcome: "reject", note: "" });
  for (const bad of [undefined, {}, { questionId: 1, outcome: "x" }, { questionId: "Q1" }, { questionId: "Q1", outcome: "x", note: 3 }]) {
    assert.throws(() => parseResolve(bad), BadRequest);
  }
  assert.throws(() => parseResolve({ questionId: "Q1", outcome: "x", note: "a".repeat(NOTE_MAX + 1) }), BadRequest);
  assert.equal(PANEL_NOTE_MAX, NOTE_MAX);
  assert.equal(typeof MCP_ENDPOINT_HINT, "string");
});

test("team: Product reads A, QA reads C; resolve Q1, re-resolve, approve; contract lists every question; Gherkin one scenario each", async () => {
  const kv = await analyzed();
  await startSession(kv, KEY, "alice", "team");
  await claimSeat(kv, KEY, "alice", "product");
  await claimSeat(kv, KEY, "john", "qa");
  await submitAndAdvance(kv, KEY, "alice", "product", await readingAnswers(kv, "A"));
  await submitAndAdvance(kv, KEY, "john", "qa", await readingAnswers(kv, "C"));
  await reveal(kv, KEY, "alice");

  let st = await buildState(kv, KEY, "alice", NOW);
  const s = st.session!;
  assert.deepEqual(s.agreement?.perQuestion, { Q1: false, Q2: true, Q3: true });
  assert.deepEqual(openQuestions(s), ["Q1"]);
  await assert.rejects(approveContract(kv, KEY, "alice"), (e: unknown) => e instanceof Refusal && e.code === "unresolved");
  await assert.rejects(resolve(kv, KEY, "alice", parseResolve({ questionId: "Q2", outcome: "reject" })), (e: unknown) => e instanceof Refusal && e.code === "no-disagreement");

  // A decision can be changed until approval; the newest wins.
  await resolve(kv, KEY, "alice", parseResolve({ questionId: "Q1", outcome: "approve", note: "first try" }));
  await resolve(kv, KEY, "john", parseResolve({ questionId: "Q1", outcome: "reject", note: "Discount exclusion wins." }));
  st = await buildState(kv, KEY, "alice", NOW);
  assert.deepEqual(openQuestions(st.session!), []);
  assert.equal(st.session!.decisions.Q1.by, "john");

  await approveContract(kv, KEY, "alice");
  // Reloaded by the other user.
  st = await buildState(kv, KEY, "john", NOW);
  const c = st.contract!;
  assert.equal(st.session?.status, "resolved");
  assert.equal(c.approvedBy, "alice");
  assert.deepEqual(c.contract.examples.map((e) => [e.outcome, e.source, e.note]), [
    ["reject", "resolved", "Discount exclusion wins."],
    ["reject", "agreed", undefined],
    ["approve", "agreed", undefined],
  ]);
  assert.equal(c.contract.examples.length, st.session!.questions.length);
  assert.equal(exampleLine(c.contract.vocabulary, c.contract.examples[0]), "Days since purchase 0, premium customer: yes, discounted purchase: yes → reject");
  assert.equal(contractReadingsLine(c, st.session), "Reading A gives the approved outcome on every example.");
  assert.equal(textChangedSinceApproval(st), false);

  const text = await exportGherkin(kv, KEY);
  assert.equal(text, contractGherkin(c, KEY));
  assert.equal(text.match(/^  Scenario: /gm)?.length, 3);
  assert.equal(text.match(/^    Then the outcome is "/gm)?.length, 3);
  assert.ok(text.startsWith(`Feature: Behaviour contract for ${KEY}\n`));
  assert.ok(text.includes("# Resolved: Discount exclusion wins."));

  // The requirement is analyzed again after an edit: the job's hash moves on, the notice shows.
  await kv.set(`job:${KEY}`, { ...st.job!, hash: "edited" });
  assert.equal(textChangedSinceApproval(await buildState(kv, KEY, "john", NOW)), true);
});

test("solo: answers that match no reading give the 'none' line", async () => {
  const kv = await analyzed();
  await startSession(kv, KEY, "alice", "solo");
  // Q1 approve, Q2 reject, Q3 reject. Readings: A R,R,A  B R,R,R  C A,R,A  D A,A,A. None matches.
  const answers = { Q1: "approve", Q2: "reject", Q3: "reject" };
  for (const seat of ["product", "engineering", "qa"] as const) await submitAndAdvance(kv, KEY, "alice", seat, answers);
  await reveal(kv, KEY, "alice");
  await approveContract(kv, KEY, "alice");
  const st = await buildState(kv, KEY, "alice", NOW);
  assert.ok(st.contract!.contract.examples.every((e) => e.source === "agreed"));
  assert.equal(contractReadingsLine(st.contract!, st.session), "None of the proposed readings gives the approved outcome on every example.");
});

test("no contract: export refuses; a session on other text says the contract predates the readings", async () => {
  const kv = await analyzed();
  await assert.rejects(exportGherkin(kv, KEY), (e: unknown) => e instanceof BadRequest && e.code === "no-contract");
  await startSession(kv, KEY, "alice", "team");
  const st = await buildState(kv, KEY, "alice", NOW);
  const old = { contract: { vocabulary: st.session!.vocabulary, examples: [] }, approvedAt: "x", approvedBy: "bob", sourceHash: "older", textChanged: true };
  assert.match(contractReadingsLine(old, st.session), /earlier version of the text/);
  assert.equal(textChangedSinceApproval({ ...st, contract: old }), true);
});
