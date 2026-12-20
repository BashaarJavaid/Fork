// Reveal wording (DESIGN.md §11 screen 7, D10). Pure: no React, no Forge, so revealText.test.ts checks every number.
import type { Interpretation, Question, Seat } from "../core/index";

export const SEAT_NAMES: Record<Seat, string> = { product: "Product", engineering: "Engineering", qa: "QA" };

/** "free_shipping" → "free shipping". Display only: never for a stored value, a radio value, tool JSON or Gherkin. */
export const outcomeLabel = (o: string) => o.replace(/_/g, " ");

/** "A", "A and C", "A, B and C". */
export function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** "reading B", "readings A and C", "none of the proposed readings". */
export function readingsPhrase(ids: string[]): string {
  if (!ids.length) return "none of the proposed readings";
  return `${ids.length === 1 ? "reading" : "readings"} ${joinAnd(ids)}`;
}

/** One line per seat under the reveal, from SessionView.matches. `ids` undefined means the seat did not submit. */
export function seatMatchLine(seat: Seat, ids: string[] | undefined): string {
  if (!ids) return `${SEAT_NAMES[seat]} did not answer.`;
  return `${SEAT_NAMES[seat]}'s answers match ${readingsPhrase(ids)}.`;
}

/**
 * The solo second headline (D10): only when every question is agreed. `agreed` is the one answer per question.
 * Counted straight from each question's `outcomes` (interpretation id → outcome), so it needs no evaluation.
 * Returns null when not every question has an agreed answer.
 */
export function soloSummary(
  questions: Question[],
  interpretations: Interpretation[],
  agreed: Record<string, string | undefined>,
  subject = "Your answers",
): string[] | null {
  if (!questions.length || questions.some((q) => agreed[q.id] === undefined)) return null;
  const y = questions.length;
  const diff = interpretations.map((i) => ({
    id: i.id,
    n: questions.filter((q) => q.outcomes[i.id] !== agreed[q.id]).length,
  }));
  const matched = diff.filter((d) => d.n === 0).map((d) => d.id);
  const lines = [`${subject} match ${readingsPhrase(matched)}.`];
  for (const d of diff) {
    if (d.n > 0) lines.push(`Reading ${d.id} gives a different outcome on ${d.n} of ${y} ${y === 1 ? "question" : "questions"}.`);
  }
  return lines;
}

/** The single answer per question when every submitted seat gave the same one; undefined where they differ. */
export function agreedAnswers(
  questions: Question[],
  seats: Partial<Record<Seat, { answers?: Record<string, string> }>>,
): Record<string, string | undefined> {
  const given = Object.values(seats).flatMap((s) => (s?.answers ? [s.answers] : []));
  const out: Record<string, string | undefined> = {};
  for (const q of questions) {
    const a = given.map((g) => g[q.id]);
    out[q.id] = given.length >= 2 && a.every((x) => x !== undefined && x === a[0]) ? a[0] : undefined;
  }
  return out;
}
