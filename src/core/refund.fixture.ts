// The refund example from tickets/T-10-rule-core.md, with three hand-written interpretations.
import type { Interpretation, SourceText, Vocabulary } from "./types";

export const refundText =
  "Customers can request a refund within 30 days of purchase. Premium customers receive an additional 15 days. Discounted purchases are excluded.";

export const refundSources: SourceText[] = [{ kind: "issue", text: refundText }];

export const refundVocabulary: Vocabulary = {
  inputs: [
    { name: "days_since_purchase", label: "Days since purchase", kind: "int", min: 0, max: 60, boundaries: [30, 45] },
    { name: "premium", label: "Premium customer", kind: "bool" },
    { name: "discounted", label: "Discounted purchase", kind: "bool" },
  ],
  outcomes: ["approve", "reject"],
};

const days = (op: "le" | "lt", value: number) => ({ input: "days_since_purchase", op, value });
const premium = { input: "premium", op: "eq" as const, value: true };
const discounted = { input: "discounted", op: "eq" as const, value: true };

export const refundA: Interpretation = {
  id: "A",
  title: "Day 30 counts; discount exclusion wins",
  summary: "Refunds up to and including day 30, or day 45 for premium. Discounted purchases never qualify.",
  rules: [
    { when: discounted, then: "reject" },
    { when: { all: [premium, days("le", 45)] }, then: "approve" },
    { when: days("le", 30), then: "approve" },
  ],
  otherwise: "reject",
  basis: [{ kind: "issue", quote: "within 30 days of purchase" }],
};

export const refundB: Interpretation = {
  id: "B",
  title: "Day 30 does not count",
  summary: "\"Within 30 days\" means before day 30, so day 30 (or day 45 for premium) is too late.",
  rules: [
    { when: discounted, then: "reject" },
    { when: { all: [premium, days("lt", 45)] }, then: "approve" },
    { when: days("lt", 30), then: "approve" },
  ],
  otherwise: "reject",
  basis: [{ kind: "issue", quote: "within 30 days" }],
};

export const refundC: Interpretation = {
  id: "C",
  title: "Premium overrides the discount exclusion",
  summary: "Premium customers get their 45 days even on discounted purchases.",
  rules: [
    { when: { all: [premium, days("le", 45)] }, then: "approve" },
    { when: discounted, then: "reject" },
    { when: days("le", 30), then: "approve" },
  ],
  otherwise: "reject",
  basis: [{ kind: "issue", quote: "Premium customers receive an additional 15 days" }],
};

export const refundInterps = [refundA, refundB, refundC];
