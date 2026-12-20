// The rule language (DESIGN.md §4) and core contract types (§5).

export type InputDef =
  | { name: string; label: string; kind: "enum"; values: string[] }
  | { name: string; label: string; kind: "bool" }
  | { name: string; label: string; kind: "int"; min: number; max: number; boundaries: number[] };

export type Vocabulary = {
  inputs: InputDef[];
  outcomes: string[];
};

export type Value = string | number | boolean;

export type Op = "eq" | "ne" | "lt" | "le" | "gt" | "ge";

export type Cond =
  | { all: Cond[] }
  | { any: Cond[] }
  | { not: Cond }
  | { input: string; op: Op; value: Value };

export type Rule = { when: Cond; then: string };

export type Basis =
  | { kind: "issue"; quote: string }
  | { kind: "linked-issue"; key: string; quote: string }
  | { kind: "assumption"; text: string };

export type Interpretation = {
  id: string;
  title: string;
  summary: string;
  rules: Rule[];
  otherwise: string;
  basis: Basis[];
};

export type Extraction =
  | { supported: true; vocabulary: Vocabulary; interpretations: Interpretation[] }
  | { supported: false; reason: string };

/** Text a basis quote is checked against: the issue itself, or a linked issue by key. */
export type SourceText =
  | { kind: "issue"; text: string }
  | { kind: "linked-issue"; key: string; text: string };

export type Seat = "product" | "engineering" | "qa";

export type Scenario = Record<string, Value>;

/** outcomes: interpretation id → outcome */
export type Question = { id: string; scenario: Scenario; outcomes: Record<string, string> };

export type Example = {
  scenario: Scenario;
  outcome: string;
  source: "agreed" | "resolved";
  note?: string;
};

export type Contract = { vocabulary: Vocabulary; examples: Example[] };
