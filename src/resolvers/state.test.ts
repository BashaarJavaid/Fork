import { test } from "node:test";
import assert from "node:assert/strict";
import { distinguish } from "../core/index";
import { enqueueAnalysis } from "../extract/job";
import type { JobRecord } from "../extract/job";
import { SAMPLES, descriptionAdf } from "../extract/samples";
import { memoryKv } from "../store/kv";
import { Refusal } from "../store/session";
import {
  BadRequest, MISSING_MESSAGE, STALE_MESSAGE, buildState, parseAnswers, parseMode, parseSeat, pickIssueType, startSession, submitAndAdvance,
} from "./state";

const KEY = "DEMO-7";
const NOW = new Date("2026-12-20T12:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

test("fresh issue: no job, no analysis, every sample listed by id and title", async () => {
  const st = await buildState(memoryKv(), KEY, "alice", NOW);
  assert.equal(st.job, null);
  assert.equal(st.analysis, null);
  assert.equal(st.session, null);
  assert.equal(st.contract, null);
  assert.deepEqual(st.samples, SAMPLES.map((s) => ({ id: s.id, title: s.title })));
});

test("a created sample issue analyzes from the bundle; stats match distinguish", async () => {
  const kv = memoryKv();
  const s = SAMPLES[0];
  const fetchIssue = async () => ({ status: 200, body: { key: KEY, fields: { summary: s.summary, description: descriptionAdf(s) } } });
  const pushed: unknown[] = [];
  await enqueueAnalysis({ kv, fetchIssue, push: async (e) => void pushed.push(e), now: () => NOW, log: () => {} }, KEY, "alice");
  assert.equal(pushed.length, 0, "no model call");
  const st = await buildState(kv, KEY, "alice", NOW);
  assert.equal(st.job?.status, "done");
  assert.equal(st.job?.from, "sample");
  assert.ok(st.job?.hash);
  assert.ok(st.analysis?.supported);
  if (!st.analysis?.supported || !s.extraction.supported) return;
  const d = distinguish(s.extraction.vocabulary, s.extraction.interpretations);
  assert.deepEqual(st.analysis.stats, { total: d.total, divergent: d.divergent, questions: d.questions.length, equivalent: d.equivalent });
  assert.deepEqual(st.analysis.interpretations, s.extraction.interpretations);
});

test("unsupported extraction gives its reason verbatim", async () => {
  const kv = memoryKv();
  await kv.set(`job:${KEY}`, { status: "done", hash: "u", startedAt: ago(1), from: "model" } satisfies JobRecord);
  await kv.set("extraction:u", { supported: false, reason: "Only a colour change." });
  const st = await buildState(kv, KEY, "alice", NOW);
  assert.deepEqual(st.analysis, { supported: false, reason: "Only a colour change." });
});

test("in-flight job is shown as is; a dead one as failed; a done job without its extraction as failed", async () => {
  const kv = memoryKv();
  await kv.set(`job:${KEY}`, { status: "running", hash: "h", startedAt: ago(1) } satisfies JobRecord);
  assert.equal((await buildState(kv, KEY, "a", NOW)).job?.status, "running");
  await kv.set(`job:${KEY}`, { status: "queued", hash: "h", startedAt: ago(17) } satisfies JobRecord);
  const dead = await buildState(kv, KEY, "a", NOW);
  assert.deepEqual([dead.job?.status, dead.job?.error, dead.job?.hash], ["failed", STALE_MESSAGE, "h"]);
  await kv.set(`job:${KEY}`, { status: "done", hash: "gone", startedAt: ago(1) } satisfies JobRecord);
  const missing = await buildState(kv, KEY, "a", NOW);
  assert.deepEqual([missing.job?.status, missing.job?.error, missing.analysis], ["failed", MISSING_MESSAGE, null]);
});

test("pickIssueType prefers a standard type, never a subtask", () => {
  assert.equal(pickIssueType([{ id: "1", subtask: true, hierarchyLevel: -1 }, { id: "2", hierarchyLevel: 1 }, { id: "3", hierarchyLevel: 0 }]), "3");
  assert.equal(pickIssueType([{ id: "1", subtask: true }, { id: "2" }]), "2");
  assert.equal(pickIssueType([{ id: "1", subtask: true }]), undefined);
});

test("payload checks: mode, seat, answers", () => {
  assert.equal(parseMode({ mode: "solo" }), "solo");
  assert.equal(parseSeat({ seat: "qa" }), "qa");
  assert.deepEqual(parseAnswers({ answers: { q1: "approve" } }), { q1: "approve" });
  for (const bad of [undefined, {}, { mode: "pair" }, { mode: 1 }]) assert.throws(() => parseMode(bad), BadRequest);
  for (const bad of [undefined, { seat: "design" }, { seat: ["qa"] }, { seat: "toString" }]) assert.throws(() => parseSeat(bad), BadRequest);
  for (const bad of [undefined, { answers: [] }, { answers: "x" }, { answers: { q1: 1 } }, { answers: null }]) {
    assert.throws(() => parseAnswers(bad), BadRequest);
  }
});

async function analyzed(kv = memoryKv()) {
  const s = SAMPLES[0];
  const fetchIssue = async () => ({ status: 200, body: { key: KEY, fields: { summary: s.summary, description: descriptionAdf(s) } } });
  await enqueueAnalysis({ kv, fetchIssue, push: async () => {}, now: () => NOW, log: () => {} }, KEY, "alice");
  return kv;
}

test("startSession: refused before analysis; uses the job's hash; a second start returns the same session", async () => {
  await assert.rejects(startSession(memoryKv(), KEY, "alice", "team"), (e: unknown) => e instanceof BadRequest && e.code === "no-analysis");
  const kv = await analyzed();
  await startSession(kv, KEY, "alice", "team");
  const st = await buildState(kv, KEY, "alice", NOW);
  assert.equal(st.accountId, "alice");
  assert.equal(st.session?.hash, st.job?.hash);
  assert.equal(st.session?.mode, "team");
  assert.equal(st.session?.seats.product.accountId, null);
  await startSession(kv, KEY, "bob", "solo");
  assert.equal((await buildState(kv, KEY, "bob", NOW)).session?.startedBy, "alice");
});

test("solo: start claims Product; each submit moves to the next seat; earlier answers stay hidden until reveal", async () => {
  const kv = await analyzed();
  await startSession(kv, KEY, "alice", "solo");
  let st = await buildState(kv, KEY, "alice", NOW);
  assert.equal(st.session?.seats.product.accountId, "alice");
  assert.equal(st.session?.seats.engineering.accountId, null);
  const answers = Object.fromEntries(st.session!.questions.map((q) => [q.id, st.session!.vocabulary.outcomes[0]]));
  await submitAndAdvance(kv, KEY, "alice", "product", answers);
  st = await buildState(kv, KEY, "alice", NOW);
  assert.deepEqual(st.session?.seats.product, { accountId: "alice", submitted: true });
  assert.deepEqual(st.session?.seats.engineering, { accountId: "alice", submitted: false });
  assert.equal(st.session?.seats.qa.accountId, null);
  await submitAndAdvance(kv, KEY, "alice", "engineering", answers);
  await submitAndAdvance(kv, KEY, "alice", "qa", answers);
  st = await buildState(kv, KEY, "alice", NOW);
  assert.ok(!JSON.stringify(st).includes('"answers"'));
  assert.ok(SEATS_IN(st) === 3);
  await assert.rejects(submitAndAdvance(kv, KEY, "alice", "qa", answers), (e: unknown) => e instanceof Refusal && e.code === "already-submitted");
});

test("team: submitAndAdvance never claims another seat", async () => {
  const kv = await analyzed();
  await startSession(kv, KEY, "alice", "team");
  const { claimSeat } = await import("../store/session");
  await claimSeat(kv, KEY, "alice", "qa");
  const st = await buildState(kv, KEY, "alice", NOW);
  const answers = Object.fromEntries(st.session!.questions.map((q) => [q.id, st.session!.vocabulary.outcomes[0]]));
  await submitAndAdvance(kv, KEY, "alice", "qa", answers);
  const after = await buildState(kv, KEY, "alice", NOW);
  assert.equal(after.session?.seats.product.accountId, null);
  assert.deepEqual(after.session?.seats.qa.answers, answers);
});

const SEATS_IN = (st: { session: { seats: Record<string, { submitted: boolean }> } | null }) =>
  Object.values(st.session!.seats).filter((s) => s.submitted).length;

test("maskLinked hides quotes from linked issues the viewer cannot open, and only those", async () => {
  const basis = [
    { kind: "issue", quote: "own text" },
    { kind: "linked-issue", key: "OPEN-1", quote: "visible quote" },
    { kind: "linked-issue", key: "HID-1", quote: "hidden quote" },
    { kind: "linked-issue", key: "ERR-1", quote: "unknown quote" },
  ];
  const state = { analysis: { supported: true, interpretations: [{ id: "A", basis }] }, session: { interpretations: [{ id: "A", basis }] } };
  const { maskLinked } = await import("./state");
  const out = JSON.stringify(await maskLinked(state as never, async (k) => { if (k === "ERR-1") throw new Error("down"); return k === "OPEN-1"; }));
  assert.ok(out.includes("own text") && out.includes("visible quote"));
  assert.ok(!out.includes("hidden quote") && !out.includes("unknown quote") && !out.includes("HID-1"));
  assert.equal(await maskLinked(state as never, async () => true), state);
});
