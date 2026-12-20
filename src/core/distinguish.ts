import { evaluate, scenarios } from "./evaluate";
import type { Interpretation, Question, Vocabulary } from "./types";

const MAX_QUESTIONS = 8;

function popcount(n: number): number {
  let c = 0;
  for (; n; n &= n - 1) c++;
  return c;
}

export function distinguish(v: Vocabulary, interps: Interpretation[]): {
  questions: Question[];
  total: number;
  divergent: number;
  equivalent: [string, string][];
} {
  const all = scenarios(v);
  const pairs: [number, number][] = [];
  for (let a = 0; a < interps.length; a++) for (let b = a + 1; b < interps.length; b++) pairs.push([a, b]);

  // For each scenario: the outcomes, and a bitmask of the pairs it separates (at most 15 pairs for 6 readings).
  const outcomes = all.map((s) => interps.map((i) => evaluate(i, s)));
  const masks = outcomes.map((o) => pairs.reduce((m, [a, b], k) => (o[a] !== o[b] ? m | (1 << k) : m), 0));

  let separable = 0;
  let divergent = 0;
  for (const m of masks) {
    separable |= m;
    if (m) divergent++;
  }

  const questions: Question[] = [];
  let covered = 0;
  while (covered !== separable && questions.length < MAX_QUESTIONS) {
    let best = -1;
    let bestGain = 0;
    for (let k = 0; k < masks.length; k++) {
      const gain = popcount(masks[k] & ~covered);
      if (gain > bestGain) { best = k; bestGain = gain; } // strict: ties keep the earliest
    }
    covered |= masks[best];
    questions.push({
      id: `Q${questions.length + 1}`,
      scenario: all[best],
      outcomes: Object.fromEntries(interps.map((i, n) => [i.id, outcomes[best][n]])),
    });
  }

  const equivalent = pairs
    .filter((_, k) => !(separable & (1 << k)))
    .map(([a, b]) => [interps[a].id, interps[b].id] as [string, string]);

  return { questions, total: all.length, divergent, equivalent };
}
