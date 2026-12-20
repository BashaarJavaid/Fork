import { test } from "node:test";
import assert from "node:assert/strict";
import { validateExtraction } from "./index";
import { refundInterps, refundSources, refundVocabulary } from "./refund.fixture";

const good = () => structuredClone({ supported: true, vocabulary: refundVocabulary, interpretations: refundInterps });

function errorsFor(mutate: (x: any) => void): string[] {
  const raw = good();
  mutate(raw);
  const r = validateExtraction(raw, refundSources);
  assert.equal(r.ok, false, "expected a rejection");
  return r.ok ? [] : r.errors;
}

test("accepts the refund extraction unchanged, with no warnings", () => {
  const r = validateExtraction(good(), refundSources);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.value, good());
  assert.deepEqual(r.warnings, []);
});

test("accepts an unsupported extraction with a reason", () => {
  const r = validateExtraction({ supported: false, reason: "No rule here." }, []);
  assert.deepEqual(r, { ok: true, value: { supported: false, reason: "No rule here." }, warnings: [] });
  assert.equal(validateExtraction({ supported: false }, []).ok, false);
  assert.equal(validateExtraction("nope", []).ok, false);
});

test("rejects an unknown input name", () => {
  const e = errorsFor((x) => { x.interpretations[0].rules[0].when.input = "vip"; });
  assert.match(e.join("\n"), /Interpretation "A", rule 1: unknown input "vip"; use one of "days_since_purchase", "premium", "discounted"/);
});

test("rejects an outcome not in the vocabulary", () => {
  assert.match(errorsFor((x) => { x.interpretations[1].rules[0].then = "refund"; }).join("\n"),
    /Interpretation "B", rule 1: outcome "refund" is not in the vocabulary/);
  assert.match(errorsFor((x) => { x.interpretations[1].otherwise = "maybe"; }).join("\n"), /`otherwise` outcome "maybe"/);
});

test("rejects lt on an enum, and on a bool", () => {
  const withEnum = (x: any) => { x.vocabulary.inputs.push({ name: "tier", label: "Tier", kind: "enum", values: ["gold", "silver"] }); };
  assert.match(errorsFor((x) => { withEnum(x); x.interpretations[0].rules[0].when = { input: "tier", op: "lt", value: "gold" }; }).join("\n"),
    /op "lt" only works on int inputs; "tier" is enum/);
  assert.match(errorsFor((x) => { x.interpretations[0].rules[0].when = { input: "premium", op: "lt", value: true }; }).join("\n"),
    /op "lt" only works on int inputs; "premium" is bool/);
});

test("rejects an enum value not in the list, and wrongly typed values", () => {
  const e = errorsFor((x) => {
    x.vocabulary.inputs.push({ name: "tier", label: "Tier", kind: "enum", values: ["gold", "silver"] });
    x.interpretations[0].rules[0].when = { input: "tier", op: "eq", value: "bronze" };
  });
  assert.match(e.join("\n"), /value "bronze" for "tier" must be one of "gold", "silver"/);
  assert.match(errorsFor((x) => { x.interpretations[0].rules[0].when.value = "yes"; }).join("\n"), /value "yes" for "discounted" must be true or false/);
  assert.match(errorsFor((x) => { x.interpretations[0].rules[2].when.value = 30.5; }).join("\n"), /must be an integer/);
});

test("rejects a boundary outside the range", () => {
  assert.match(errorsFor((x) => { x.vocabulary.inputs[0].boundaries = [30, 90]; }).join("\n"),
    /Input "days_since_purchase" has boundary 90 outside its range 0 to 60/);
});

test("rejects more than 20,000 scenarios", () => {
  const e = errorsFor((x) => {
    for (const n of ["a", "b", "c"]) x.vocabulary.inputs.push({ name: n, label: n, kind: "int", min: 0, max: 100, boundaries: [10, 50, 90] });
  });
  // 32 refund scenarios × 11 × 11 × 11 = 42,592
  assert.match(e.join("\n"), /gives 42592 scenarios, over the limit of 20000/);
});

test("rejects nesting deeper than 4, duplicate names and ids, and bad counts", () => {
  const leaf = { input: "premium", op: "eq", value: true };
  assert.match(errorsFor((x) => { x.interpretations[0].rules[0].when = { not: { all: [{ any: [{ not: leaf }] }] } }; }).join("\n"), /nested more than 4 deep/);
  assert.equal(validateExtraction({ ...good(), interpretations: [{ ...good().interpretations[0], rules: [{ when: { not: { all: [{ any: [leaf] }] } }, then: "approve" }] }, good().interpretations[1]] }, refundSources).ok, true);
  assert.match(errorsFor((x) => { x.vocabulary.inputs[1].name = "discounted"; }).join("\n"), /Input name "discounted" is used more than once/);
  assert.match(errorsFor((x) => { x.interpretations[1].id = "A"; }).join("\n"), /Interpretation id "A" is used more than once/);
  assert.match(errorsFor((x) => { x.interpretations = [x.interpretations[0]]; }).join("\n"), /2 to 6 interpretations/);
  assert.match(errorsFor((x) => { x.vocabulary.outcomes = ["approve"]; }).join("\n"), /2 to 4 non-empty strings/);
  assert.match(errorsFor((x) => { x.interpretations[0].title = "x".repeat(60); }).join("\n"), /title` under 60 characters/);
  assert.match(errorsFor((x) => { x.interpretations[0].basis = []; }).join("\n"), /at least one `basis`/);
});

test("a quote not in its source is downgraded to an assumption with a warning", () => {
  const raw = good();
  raw.interpretations[0].basis = [
    { kind: "issue", quote: "  WITHIN 30\n days  of purchase " }, // whitespace and case differ: still found
    { kind: "issue", quote: "refunds take 5 business days" },
    { kind: "linked-issue", key: "SHOP-7", quote: "gift cards are final sale" },
  ];
  const sources = [...refundSources, { kind: "linked-issue" as const, key: "SHOP-8", text: "Gift cards are final sale." }];
  const r = validateExtraction(raw, sources);
  assert.ok(r.ok);
  if (!r.ok || !r.value.supported) return;
  assert.deepEqual(r.value.interpretations[0].basis, [
    { kind: "issue", quote: "  WITHIN 30\n days  of purchase " },
    { kind: "assumption", text: 'Not found in the issue: "refunds take 5 business days"' },
    { kind: "assumption", text: 'Not found in linked issue SHOP-7: "gift cards are final sale"' },
  ]);
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings[0], /Interpretation "A", basis 2: the quote "refunds take 5 business days" is not in the issue; it was downgraded to an assumption/);

  const linked = good();
  linked.interpretations[0].basis = [{ kind: "linked-issue", key: "SHOP-8", quote: "gift cards are FINAL sale" }];
  const ok = validateExtraction(linked, sources);
  assert.ok(ok.ok && ok.warnings.length === 0);
});
