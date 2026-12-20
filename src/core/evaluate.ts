import type { Cond, InputDef, Interpretation, Scenario, Value, Vocabulary } from "./types";

export function testPoints(input: InputDef): Value[] {
  if (input.kind === "enum") return [...input.values];
  if (input.kind === "bool") return [true, false];
  const pts = new Set<number>([input.min, input.max]);
  for (const b of input.boundaries) {
    for (const p of [b - 1, b, b + 1]) if (p >= input.min && p <= input.max) pts.add(p);
  }
  return [...pts].sort((a, b) => a - b);
}

export function scenarioCount(v: Vocabulary): number {
  return v.inputs.reduce((n, i) => n * testPoints(i).length, 1);
}

/** Cartesian product of test points; the last input varies fastest. */
export function scenarios(v: Vocabulary): Scenario[] {
  let out: Scenario[] = [{}];
  for (const input of v.inputs) {
    const pts = testPoints(input);
    const next: Scenario[] = [];
    for (const s of out) for (const p of pts) next.push({ ...s, [input.name]: p });
    out = next;
  }
  return out;
}

function holds(c: Cond, s: Scenario): boolean {
  if ("all" in c) return c.all.every((x) => holds(x, s));
  if ("any" in c) return c.any.some((x) => holds(x, s));
  if ("not" in c) return !holds(c.not, s);
  const a = s[c.input];
  switch (c.op) {
    case "eq": return a === c.value;
    case "ne": return a !== c.value;
    case "lt": return (a as number) < (c.value as number);
    case "le": return (a as number) <= (c.value as number);
    case "gt": return (a as number) > (c.value as number);
    case "ge": return (a as number) >= (c.value as number);
  }
}

/** Rules are tried in order; the first match wins, else `otherwise`. */
export function evaluate(i: Interpretation, s: Scenario): string {
  for (const r of i.rules) if (holds(r.when, s)) return r.then;
  return i.otherwise;
}
