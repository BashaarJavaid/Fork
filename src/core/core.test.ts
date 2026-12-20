import { test } from "node:test";
import assert from "node:assert/strict";
import {
  agreement, buildContract, consistentWith, describeScenario, distinguish, evaluate, replay, scenarios, testPoints, toGherkin,
} from "./index";
import type { Interpretation, Vocabulary } from "./index";
import { refundA, refundB, refundC, refundInterps, refundVocabulary } from "./refund.fixture";

test("testPoints: int 0..60 with boundaries 30, 45", () => {
  assert.deepEqual(
    testPoints({ name: "d", label: "D", kind: "int", min: 0, max: 60, boundaries: [30, 45] }),
    [0, 29, 30, 31, 44, 45, 46, 60],
  );
});

test("testPoints: clipping, enum and bool", () => {
  assert.deepEqual(testPoints({ name: "d", label: "D", kind: "int", min: 0, max: 10, boundaries: [0, 10] }), [0, 1, 9, 10]);
  assert.deepEqual(testPoints({ name: "e", label: "E", kind: "enum", values: ["x", "y"] }), ["x", "y"]);
  assert.deepEqual(testPoints({ name: "b", label: "B", kind: "bool" }), [true, false]);
});

test("scenarios: cartesian product in fixed order", () => {
  const all = scenarios(refundVocabulary);
  assert.equal(all.length, 8 * 2 * 2);
  assert.deepEqual(all[0], { days_since_purchase: 0, premium: true, discounted: true });
  assert.deepEqual(all[1], { days_since_purchase: 0, premium: true, discounted: false });
  assert.deepEqual(all[31], { days_since_purchase: 60, premium: false, discounted: false });
});

test("evaluate: rule order (first match wins) and otherwise", () => {
  const s = { days_since_purchase: 40, premium: true, discounted: true };
  assert.equal(evaluate(refundA, s), "reject"); // discount rule comes first
  assert.equal(evaluate(refundC, s), "approve"); // premium rule comes first
  assert.equal(evaluate(refundA, { days_since_purchase: 50, premium: false, discounted: false }), "reject"); // otherwise
  assert.equal(evaluate(refundA, { days_since_purchase: 30, premium: false, discounted: false }), "approve");
  assert.equal(evaluate(refundB, { days_since_purchase: 30, premium: false, discounted: false }), "reject");
  const neg: Interpretation = {
    ...refundA, rules: [{ when: { not: { any: [{ input: "premium", op: "ne", value: false }] } }, then: "approve" }],
  };
  assert.equal(evaluate(neg, { days_since_purchase: 0, premium: false, discounted: false }), "approve");
  assert.equal(evaluate(neg, { days_since_purchase: 0, premium: true, discounted: false }), "reject");
});

test("distinguish: refund example needs at most 3 questions and separates every differing pair", () => {
  const r = distinguish(refundVocabulary, refundInterps);
  assert.ok(r.questions.length <= 3, `got ${r.questions.length} questions`);
  assert.equal(r.total, 32);
  assert.deepEqual(r.equivalent, []);
  for (const [a, b] of [["A", "B"], ["A", "C"], ["B", "C"]]) {
    assert.ok(r.questions.some((q) => q.outcomes[a] !== q.outcomes[b]), `${a}/${b} not separated`);
  }
  for (const q of r.questions) for (const i of refundInterps) assert.equal(q.outcomes[i.id], evaluate(i, q.scenario));
});

test("distinguish: equivalent readings produce no question", () => {
  // Same behaviour as A, written differently: lt 31 instead of le 30, a ge/not form, a different rule order.
  const A2: Interpretation = {
    ...refundA,
    id: "A2",
    rules: [
      { when: { all: [{ input: "discounted", op: "ne", value: true }, { input: "days_since_purchase", op: "lt", value: 31 }] }, then: "approve" },
      { when: { input: "discounted", op: "eq", value: true }, then: "reject" },
      { when: { all: [{ input: "premium", op: "eq", value: true }, { not: { input: "days_since_purchase", op: "ge", value: 46 } }] }, then: "approve" },
    ],
  };
  const r = distinguish(refundVocabulary, [refundA, A2]);
  assert.deepEqual(r.equivalent, [["A", "A2"]]);
  assert.equal(r.questions.length, 0);
  assert.equal(r.divergent, 0);
  const r3 = distinguish(refundVocabulary, [refundA, A2, refundB]);
  assert.deepEqual(r3.equivalent, [["A", "A2"]]);
  assert.equal(r3.questions.length, 1);
});

test("distinguish: deterministic on repeated calls", () => {
  const first = distinguish(refundVocabulary, refundInterps);
  for (let n = 0; n < 5; n++) assert.deepEqual(distinguish(refundVocabulary, refundInterps), first);
});

test("distinguish: 20,000 scenarios and 6 interpretations in under one second", () => {
  const enumOf = (name: string, k: number) => ({ name, label: name, kind: "enum" as const, values: Array.from({ length: k }, (_, n) => `v${n}`) });
  const v: Vocabulary = {
    inputs: [
      enumOf("a", 5), enumOf("b", 5), enumOf("c", 5), enumOf("d", 5), enumOf("e", 4),
      { name: "n", label: "n", kind: "int", min: 0, max: 60, boundaries: [30, 45] },
    ],
    outcomes: ["x", "y", "z"],
  };
  const interps: Interpretation[] = Array.from({ length: 6 }, (_, k) => ({
    id: String.fromCharCode(65 + k), title: "t", summary: "s", otherwise: "z", basis: [{ kind: "assumption", text: "t" }],
    rules: [
      { when: { all: [{ input: "a", op: "eq", value: `v${k % 5}` }, { input: "n", op: "le", value: 30 + k }] }, then: "x" },
      { when: { any: [{ input: "b", op: "ne", value: `v${(k + 1) % 5}` }, { input: "e", op: "eq", value: "v1" }] }, then: "y" },
      { when: { not: { input: "n", op: "gt", value: 45 - k } }, then: "x" },
    ],
  }));
  assert.equal(scenarios(v).length, 20000);
  const t0 = performance.now();
  const r = distinguish(v, interps);
  const ms = performance.now() - t0;
  console.log(`distinguish: ${r.total} scenarios, 6 interpretations, ${r.questions.length} questions, ${ms.toFixed(0)} ms`);
  assert.equal(r.total, 20000);
  assert.ok(ms < 1000, `took ${ms} ms`);
});

test("agreement: needs two or more matching answers", () => {
  const { questions } = distinguish(refundVocabulary, refundInterps);
  const [q1, q2] = questions;
  const r = agreement(questions, {
    product: { [q1.id]: "approve", [q2.id]: "reject" },
    engineering: { [q1.id]: "approve", [q2.id]: "approve" },
    qa: { [q1.id]: "approve", [q2.id]: "reject" },
  });
  assert.deepEqual(r.perQuestion, { [q1.id]: true, [q2.id]: false });
  assert.equal(r.agreed, 1);
  assert.equal(r.total, 2);
  assert.equal(agreement(questions, { product: { [q1.id]: "approve" } }).perQuestion[q1.id], false);
});

test("buildContract and consistentWith", () => {
  const { questions } = distinguish(refundVocabulary, refundInterps);
  const answers = Object.fromEntries(questions.map((q) => [q.id, q.outcomes.A]));
  const c = buildContract(refundVocabulary, questions, answers, { [questions[0].id]: "Discount exclusion wins." });
  assert.equal(c.examples.length, questions.length);
  assert.equal(c.examples[0].source, "resolved");
  assert.equal(c.examples[0].note, "Discount exclusion wins.");
  assert.equal(c.examples[1].source, "agreed");
  assert.deepEqual(consistentWith(c, refundInterps), ["A"]);
});

test("replay: a candidate that changes exactly two approved examples", () => {
  const scen = (d: number, p: boolean, x: boolean) => ({ days_since_purchase: d, premium: p, discounted: x });
  const c = {
    vocabulary: refundVocabulary,
    examples: [
      { scenario: scen(30, false, false), outcome: "approve", source: "agreed" as const },
      { scenario: scen(45, true, true), outcome: "reject", source: "agreed" as const },
      { scenario: scen(10, false, false), outcome: "approve", source: "agreed" as const },
      { scenario: scen(50, true, false), outcome: "reject", source: "resolved" as const },
    ],
  };
  // C's premium-first order (approves day 45 premium+discounted) plus B's strict "before day 30".
  const candidate: Interpretation = {
    ...refundC,
    rules: [refundC.rules[0], refundC.rules[1], { when: { input: "days_since_purchase", op: "lt", value: 30 }, then: "approve" }],
  };
  const r = replay(c, candidate);
  assert.equal(r.changed.length, 2);
  assert.deepEqual(r.changed.map((x) => [x.example.scenario, x.now]), [[scen(30, false, false), "reject"], [scen(45, true, true), "approve"]]);
  assert.deepEqual(r.unchanged, [c.examples[2], c.examples[3]]);
});

test("describeScenario and toGherkin", () => {
  const s = { days_since_purchase: 40, premium: true, discounted: false };
  assert.equal(describeScenario(refundVocabulary, s), "Days since purchase 40, premium customer: yes, discounted purchase: no");
  const c = buildContract(refundVocabulary, [{ id: "Q1", scenario: s, outcomes: {} }], { Q1: "approve" });
  assert.equal(
    toGherkin(c, "Refunds"),
    [
      "Feature: Refunds",
      "",
      "  Scenario: 1. Days since purchase 40, premium customer: yes, discounted purchase: no",
      "    Given days since purchase is 40",
      "    And premium customer is true",
      "    And discounted purchase is false",
      "    When the rule is applied",
      '    Then the outcome is "approve"',
      "",
    ].join("\n"),
  );
});
