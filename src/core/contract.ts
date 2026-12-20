import { evaluate } from "./evaluate";
import type { Contract, Example, Interpretation, Question, Scenario, Seat, Vocabulary } from "./types";

/** A question is agreed when at least two seats answered it and all their answers match. */
export function agreement(
  questions: Question[],
  votes: Partial<Record<Seat, Record<string, string>>>,
): { perQuestion: Record<string, boolean>; agreed: number; total: number } {
  const perQuestion: Record<string, boolean> = {};
  let agreed = 0;
  for (const q of questions) {
    const answers = Object.values(votes)
      .map((v) => v?.[q.id])
      .filter((a): a is string => a !== undefined);
    const ok = answers.length >= 2 && answers.every((a) => a === answers[0]);
    perQuestion[q.id] = ok;
    if (ok) agreed++;
  }
  return { perQuestion, agreed, total: questions.length };
}

/**
 * answers: question id → outcome. resolved: question id → note, for questions settled after a
 * disagreement; those examples get source "resolved". Unanswered questions are left out.
 */
export function buildContract(
  v: Vocabulary,
  questions: Question[],
  answers: Record<string, string>,
  resolved: Record<string, string> = {},
): Contract {
  const examples: Example[] = [];
  for (const q of questions) {
    const outcome = answers[q.id];
    if (outcome === undefined) continue;
    examples.push(
      q.id in resolved
        ? { scenario: q.scenario, outcome, source: "resolved", note: resolved[q.id] }
        : { scenario: q.scenario, outcome, source: "agreed" },
    );
  }
  return { vocabulary: v, examples };
}

/** Ids of the interpretations that give the approved outcome on every example. */
export function consistentWith(c: Contract, interps: Interpretation[]): string[] {
  return interps.filter((i) => c.examples.every((e) => evaluate(i, e.scenario) === e.outcome)).map((i) => i.id);
}

export function replay(
  c: Contract,
  candidate: Interpretation,
): { unchanged: Example[]; changed: { example: Example; now: string }[] } {
  const unchanged: Example[] = [];
  const changed: { example: Example; now: string }[] = [];
  for (const example of c.examples) {
    const now = evaluate(candidate, example.scenario);
    if (now === example.outcome) unchanged.push(example);
    else changed.push({ example, now });
  }
  return { unchanged, changed };
}

function lowerFirst(s: string): string {
  return /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
}

function parts(v: Vocabulary, s: Scenario): string[] {
  return v.inputs.map((i) => {
    const val = s[i.name];
    if (i.kind === "bool") return val ? i.label : `not ${lowerFirst(i.label)}`;
    return i.kind === "int" ? `${i.label} ${val}` : `${i.label}: ${val}`;
  });
}

/** e.g. "Days since purchase 40, premium customer, not discounted purchase" */
export function describeScenario(v: Vocabulary, s: Scenario): string {
  const text = parts(v, s)
    .map((p, n) => (n === 0 ? p : lowerFirst(p)))
    .join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function toGherkin(c: Contract, title: string): string {
  const lines = [`Feature: ${oneLine(title)}`];
  c.examples.forEach((e, n) => {
    lines.push("", `  Scenario: ${n + 1}. ${describeScenario(c.vocabulary, e.scenario)}`);
    if (e.note) lines.push(`    # Resolved: ${oneLine(e.note)}`);
    c.vocabulary.inputs.forEach((i, k) => {
      const val = e.scenario[i.name];
      const shown = typeof val === "string" ? `"${val}"` : String(val);
      lines.push(`    ${k === 0 ? "Given" : "And"} ${lowerFirst(i.label)} is ${shown}`);
    });
    lines.push("    When the rule is applied", `    Then the outcome is "${e.outcome}"`);
  });
  return lines.join("\n") + "\n";
}
