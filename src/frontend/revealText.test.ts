import { test } from "node:test";
import assert from "node:assert/strict";
import { distinguish } from "../core/index";
import type { Interpretation, Question } from "../core/index";
import { refundInterps, refundVocabulary } from "../core/refund.fixture";
import { memoryKv } from "../store/kv";
import { claimSeat, createSession, readState, reveal, submitVotes } from "../store/session";
import { agreedAnswers, joinAnd, readingsPhrase, seatMatchLine, soloSummary } from "./revealText";

// Plain data: three readings, four questions. Hand count against answers [x, x, y, y]:
//   A gives x,x,x,x → differs on q3, q4 → 2.  B gives x,x,y,y → 0.  C gives y,x,y,x → differs on q1, q4 → 2.
const R = (id: string) => ({ id }) as Interpretation;
const Q = (id: string, a: string, b: string, c: string): Question => ({ id, scenario: {}, outcomes: { A: a, B: b, C: c } });
const qs = [Q("q1", "x", "x", "y"), Q("q2", "x", "x", "x"), Q("q3", "x", "y", "y"), Q("q4", "x", "y", "x")];
const rs = [R("A"), R("B"), R("C")];

test("wording helpers", () => {
  assert.equal(joinAnd(["A"]), "A");
  assert.equal(joinAnd(["A", "C"]), "A and C");
  assert.equal(joinAnd(["A", "B", "C"]), "A, B and C");
  assert.equal(readingsPhrase([]), "none of the proposed readings");
  assert.equal(seatMatchLine("product", ["B"]), "Product's answers match reading B.");
  assert.equal(seatMatchLine("qa", ["A", "C"]), "QA's answers match readings A and C.");
  assert.equal(seatMatchLine("engineering", []), "Engineering's answers match none of the proposed readings.");
  assert.equal(seatMatchLine("qa", undefined), "QA did not answer.");
});

test("soloSummary: one match, counts per other reading", () => {
  assert.deepEqual(soloSummary(qs, rs, { q1: "x", q2: "x", q3: "y", q4: "y" }), [
    "Your answers match reading B.",
    "Reading A gives a different outcome on 2 of 4 questions.",
    "Reading C gives a different outcome on 2 of 4 questions.",
  ]);
});

test("soloSummary: none match, several match, not all agreed", () => {
  // y,y,x,y: A differs q1,q2,q4 = 3; B differs q1,q2,q3 = 3; C differs q2,q3,q4 = 3.
  assert.deepEqual(soloSummary(qs, rs, { q1: "y", q2: "y", q3: "x", q4: "y" }), [
    "Your answers match none of the proposed readings.",
    "Reading A gives a different outcome on 3 of 4 questions.",
    "Reading B gives a different outcome on 3 of 4 questions.",
    "Reading C gives a different outcome on 3 of 4 questions.",
  ]);
  const twin = [...rs, R("D")];
  const qd = qs.map((q) => ({ ...q, outcomes: { ...q.outcomes, D: q.outcomes.B } }));
  assert.deepEqual(soloSummary(qd, twin, { q1: "x", q2: "x", q3: "y", q4: "y" }, "The answers")?.[0], "The answers match readings B and D.");
  assert.equal(soloSummary(qs, rs, { q1: "x", q2: "x", q3: "y" }), null);
});

test("agreedAnswers: needs two seats and identical answers", () => {
  const a = { q1: "x", q2: "y" };
  assert.deepEqual(agreedAnswers([qs[0], qs[1]], { product: { answers: a } }), { q1: undefined, q2: undefined });
  assert.deepEqual(agreedAnswers([qs[0], qs[1]], { product: { answers: a }, qa: { answers: { q1: "x", q2: "x" } }, engineering: {} }), {
    q1: "x",
    q2: undefined,
  });
});

test("solo end to end on the refund fixture: summary agrees with readState's matches and agreement", async () => {
  const kv = memoryKv();
  await kv.set("extraction:h", { supported: true, vocabulary: refundVocabulary, interpretations: refundInterps });
  await createSession(kv, { issueKey: "K-1", accountId: "me", mode: "solo", hash: "h" });
  const { questions } = distinguish(refundVocabulary, refundInterps);
  const asB = Object.fromEntries(questions.map((q) => [q.id, q.outcomes.B]));
  for (const seat of ["product", "engineering", "qa"] as const) {
    await claimSeat(kv, "K-1", "me", seat);
    await submitVotes(kv, "K-1", "me", seat, asB);
  }
  await reveal(kv, "K-1", "me");
  const s = (await readState(kv, "K-1", "me")).session!;
  assert.equal(s.agreement!.agreed, questions.length);
  const lines = soloSummary(s.questions, s.interpretations, agreedAnswers(s.questions, s.seats))!;
  assert.equal(lines[0], `Your answers match ${readingsPhrase(s.matches!.product!)}.`);
  assert.deepEqual(s.matches!.product, ["B"]);
  for (const i of refundInterps.filter((i) => i.id !== "B")) {
    const n = questions.filter((q) => q.outcomes[i.id] !== q.outcomes.B).length;
    assert.ok(n > 0);
    assert.ok(lines.includes(`Reading ${i.id} gives a different outcome on ${n} of ${questions.length} questions.`), lines.join("\n"));
  }
});
