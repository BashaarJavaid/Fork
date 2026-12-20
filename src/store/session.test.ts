import { test } from "node:test";
import assert from "node:assert/strict";
import { buildContract, consistentWith, distinguish } from "../core/index";
import type { Seat } from "../core/index";
import { refundInterps, refundVocabulary } from "../core/refund.fixture";
import { memoryKv } from "./kv";
import {
  Refusal, approveContract, claimSeat, createSession, readState, releaseSeat, resolve, reveal, submitVotes,
} from "./session";
import type { ContractRecord, RefusalCode, SessionRecord } from "./session";

const KEY = "DEMO-1";
const HASH = "h1";
const { questions } = distinguish(refundVocabulary, refundInterps);
/** The answers interpretation `id` would give. */
const as = (id: string) => Object.fromEntries(questions.map((q) => [q.id, q.outcomes[id]]));

async function setup(mode: "team" | "solo" = "team", hash = HASH) {
  const kv = memoryKv();
  await kv.set(`extraction:${hash}`, { supported: true, vocabulary: refundVocabulary, interpretations: refundInterps, model: "m", at: "t" });
  await createSession(kv, { issueKey: KEY, accountId: "alice", mode, hash });
  return kv;
}

async function refused(p: Promise<unknown>, code: RefusalCode) {
  await assert.rejects(p, (e: unknown) => e instanceof Refusal && e.code === code);
}

/** Every distinct answer string a seat could leak, searched for in the serialised state. */
function leaks(json: string, answers: Record<string, string>) {
  return Object.entries(answers).some(([q, o]) => json.includes(`"${q}":"${o}"`));
}

test("createSession stores questions and stats from distinguish", async () => {
  const kv = await setup();
  const s = await kv.get<SessionRecord>(`session:${KEY}`);
  const d = distinguish(refundVocabulary, refundInterps);
  assert.deepEqual(s!.questions, d.questions);
  assert.deepEqual(s!.stats, { total: d.total, divergent: d.divergent, equivalent: d.equivalent });
  assert.equal(s!.status, "voting");
  await refused(createSession(kv, { issueKey: KEY, accountId: "bob", mode: "team", hash: HASH }), "session-exists");
  await kv.set("extraction:u", { supported: false, reason: "No rules here." });
  await refused(createSession(kv, { issueKey: "X-1", accountId: "a", mode: "team", hash: "u" }), "unsupported");
  await refused(createSession(kv, { issueKey: "X-1", accountId: "a", mode: "team", hash: "none" }), "no-extraction");
});

test("team: before reveal, B sees none of A's answers; A sees only their own", async () => {
  const kv = await setup();
  await claimSeat(kv, KEY, "alice", "product");
  await claimSeat(kv, KEY, "bob", "engineering");
  await submitVotes(kv, KEY, "alice", "product", as("A"));
  const forBob = await readState(kv, KEY, "bob");
  const json = JSON.stringify(forBob);
  assert.ok(!leaks(json, as("A")), json);
  assert.ok(!json.includes('"answers"'));
  assert.ok(!json.includes('"matches"') && !json.includes('"agreement"'));
  assert.deepEqual(forBob.session!.seats.product, { accountId: "alice", submitted: true });
  const forAlice = await readState(kv, KEY, "alice");
  assert.deepEqual(forAlice.session!.seats.product.answers, as("A"));
  assert.equal(forAlice.session!.seats.engineering.answers, undefined);
});

test("solo: a submitted seat's answers are hidden even from its own account until reveal", async () => {
  const kv = await setup("solo");
  await refused(claimSeat(kv, KEY, "bob", "qa"), "solo-starter-only");
  for (const seat of ["product", "engineering"] as Seat[]) {
    await claimSeat(kv, KEY, "alice", seat);
    await submitVotes(kv, KEY, "alice", seat, as("A"));
  }
  for (const who of ["alice", "bob"]) {
    const json = JSON.stringify(await readState(kv, KEY, who));
    assert.ok(!json.includes('"answers"') && !leaks(json, as("A")), json);
  }
  await claimSeat(kv, KEY, "alice", "qa");
  await submitVotes(kv, KEY, "alice", "qa", as("B"));
  assert.ok(!JSON.stringify(await readState(kv, KEY, "alice")).includes('"answers"'));
  const st = await reveal(kv, KEY, "alice");
  assert.deepEqual(st.session!.seats.qa.answers, as("B"));
});

test("seats: taken seat, one seat per account in team mode, release before submit", async () => {
  const kv = await setup();
  await claimSeat(kv, KEY, "alice", "product");
  await refused(claimSeat(kv, KEY, "bob", "product"), "seat-taken");
  await refused(claimSeat(kv, KEY, "alice", "qa"), "one-seat-per-account");
  await refused(releaseSeat(kv, KEY, "bob", "product"), "not-your-seat");
  await releaseSeat(kv, KEY, "alice", "product");
  await claimSeat(kv, KEY, "bob", "product");
  await submitVotes(kv, KEY, "bob", "product", as("A"));
  await refused(releaseSeat(kv, KEY, "bob", "product"), "already-submitted");
});

test("two simultaneous claims of the same seat: exactly one succeeds", async () => {
  const kv = await setup();
  const results = await Promise.allSettled([
    claimSeat(kv, KEY, "bob", "qa"),
    claimSeat(kv, KEY, "carol", "qa"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.ok(lost.reason instanceof Refusal && lost.reason.code === "seat-taken");
});

test("submitVotes rejects missing, unknown and out-of-vocabulary answers; a submitted seat cannot change", async () => {
  const kv = await setup();
  await claimSeat(kv, KEY, "alice", "product");
  const { [questions[0].id]: _dropped, ...missing } = as("A");
  await refused(submitVotes(kv, KEY, "alice", "product", missing), "bad-answers");
  await refused(submitVotes(kv, KEY, "alice", "product", { ...as("A"), [questions[0].id]: "maybe" }), "bad-answers");
  await refused(submitVotes(kv, KEY, "alice", "product", { ...as("A"), Q99: "approve" }), "bad-answers");
  await refused(submitVotes(kv, KEY, "bob", "product", as("A")), "not-your-seat");
  await submitVotes(kv, KEY, "alice", "product", as("A"));
  await refused(submitVotes(kv, KEY, "alice", "product", as("B")), "already-submitted");
});

test("reveal (D11): one seat refused; two seats only the starter; three anyone. matches only after", async () => {
  const kv = await setup();
  await claimSeat(kv, KEY, "alice", "product");
  await submitVotes(kv, KEY, "alice", "product", as("A"));
  await refused(reveal(kv, KEY, "alice"), "reveal-too-early");
  await claimSeat(kv, KEY, "bob", "engineering");
  await submitVotes(kv, KEY, "bob", "engineering", as("B"));
  await refused(reveal(kv, KEY, "bob"), "reveal-starter-only");
  assert.equal((await readState(kv, KEY, "alice")).session!.matches, undefined);
  const st = await reveal(kv, KEY, "alice");
  assert.equal(st.session!.status, "revealed");
  assert.deepEqual(st.session!.seats.product.answers, as("A"));
  assert.deepEqual(st.session!.seats.engineering.answers, as("B"));
  await refused(claimSeat(kv, KEY, "carol", "qa"), "voting-closed");

  const kv3 = await setup();
  const who: Record<Seat, string> = { product: "alice", engineering: "bob", qa: "carol" };
  for (const seat of ["product", "engineering", "qa"] as Seat[]) {
    await claimSeat(kv3, KEY, who[seat], seat);
    await submitVotes(kv3, KEY, who[seat], seat, as(seat === "qa" ? "C" : "A"));
  }
  const after = await reveal(kv3, KEY, "carol");
  for (const seat of ["product", "engineering", "qa"] as Seat[]) {
    const a = after.session!.seats[seat].answers!;
    assert.deepEqual(after.session!.matches![seat], consistentWith(buildContract(refundVocabulary, questions, a), refundInterps));
  }
  assert.ok(after.session!.matches!.product!.includes("A"));
});

test("resolve and approveContract; stored contract equals buildContract; new text marks it changed", async () => {
  const kv = await setup();
  await claimSeat(kv, KEY, "alice", "product");
  await claimSeat(kv, KEY, "bob", "engineering");
  await submitVotes(kv, KEY, "alice", "product", as("A"));
  const bobs = as("B");
  await submitVotes(kv, KEY, "bob", "engineering", bobs);
  const q0 = questions[0];
  await refused(resolve(kv, KEY, "bob", { questionId: q0.id, outcome: "approve", note: "n" }), "not-revealed");
  await reveal(kv, KEY, "alice");
  const st = await readState(kv, KEY, "bob");
  const disagreed = questions.filter((q) => !st.session!.agreement!.perQuestion[q.id]);
  const agreed = questions.filter((q) => st.session!.agreement!.perQuestion[q.id]);
  assert.ok(disagreed.length > 0);
  if (agreed.length) await refused(resolve(kv, KEY, "bob", { questionId: agreed[0].id, outcome: "approve", note: "" }), "no-disagreement");
  await refused(resolve(kv, KEY, "bob", { questionId: disagreed[0].id, outcome: "maybe", note: "" }), "bad-outcome");
  await refused(resolve(kv, KEY, "bob", { questionId: "Q99", outcome: "approve", note: "" }), "unknown-question");
  await refused(approveContract(kv, KEY, "alice"), "unresolved");

  const answers = as("A");
  const notes: Record<string, string> = {};
  for (const q of disagreed) {
    await resolve(kv, KEY, "bob", { questionId: q.id, outcome: bobs[q.id], note: `note ${q.id}` });
    answers[q.id] = bobs[q.id];
    notes[q.id] = `note ${q.id}`;
  }
  const done = await approveContract(kv, KEY, "alice");
  assert.equal(done.session!.status, "resolved");
  const stored = await kv.get<ContractRecord>(`contract:${KEY}`);
  assert.deepEqual(stored!.contract, buildContract(refundVocabulary, questions, answers, notes));
  assert.equal(stored!.sourceHash, HASH);
  assert.equal(done.contract!.textChanged, false);
  await refused(approveContract(kv, KEY, "alice"), "not-revealed");

  // The ticket text changes: a new analysis starts a new session; the old contract stays readable.
  await kv.set("extraction:h2", { supported: true, vocabulary: refundVocabulary, interpretations: refundInterps });
  const fresh = await createSession(kv, { issueKey: KEY, accountId: "bob", mode: "team", hash: "h2" });
  assert.equal(fresh.session!.status, "voting");
  assert.equal(fresh.session!.seats.product.accountId, null);
  assert.deepEqual(fresh.contract!.contract, stored!.contract);
  assert.equal(fresh.contract!.textChanged, true);
});
