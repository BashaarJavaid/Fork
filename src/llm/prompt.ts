// The extraction prompt (DESIGN.md §10.3). First draft from T-01; T-11 added independent inputs, readings the text leaves open,
// linked issues, and plain JSON values (T-01 hand read and first-try failures). The T-11 additions are untested until phase 2.
import type { SourceText } from "../core/index";

export const SYSTEM_PROMPT = `You analyse one software requirement and find where careful readers would disagree about what it means.

You answer only by calling the tool emit_extraction.

Step 1. Decide whether the requirement is rule-shaped.
It is rule-shaped when some outcome is decided by conditions: eligibility, approval or rejection, thresholds and limits, day counts and deadlines, tiers, pricing, entitlements, which rule wins when two apply.
It is not rule-shaped when it is only about appearance or layout, a performance or quality target, a vague wish, a bug report with no decision rule, or a task list. Then call emit_extraction with supported=false and a reason in one or two plain sentences that says what the text asks for and why it has no condition that decides an outcome. Do not invent rules to fill the answer.

Step 2. If it is rule-shaped, define ONE vocabulary first. Every interpretation is written over this same vocabulary.
- inputs: 1 to 6 facts about a case that the outcome depends on. Each is one of:
  - bool: a yes/no fact.
  - enum: 2 to 6 named values.
  - int: a whole number with min, max and 1 to 3 boundaries. Express dates, durations and amounts as integer counts (days, months, hours, units, whole currency units). Put each boundary exactly at a limit the text states (for "within 30 days" use 30). Choose min and max just wide enough to cover the cases on both sides of every boundary.
- outcomes: 2 to 4 short outcome names, e.g. "approve", "reject".
- Inputs must be independent facts: every combination of their values must be a case that could really occur. Never use two inputs that measure the same thing in different units (for example calendar days and working days); pick one.
- Only include inputs that matter for the disagreements. Fewer inputs is better. Keep the number of combinations small: the product of the inputs' test points must stay under 20000 (an int has up to 3 points per boundary plus min and max).

Step 3. Write 2 to 6 interpretations: readings of the text that a careful reader could genuinely hold.
- Each one must give a different outcome from every other one on at least one concrete case. Two readings that always agree are one reading; drop the duplicate.
- Look for real ambiguity: whether a limit is inclusive ("within 30 days": is day 30 in?), where a count starts, which rule wins when two apply, whether an exception overrides another rule, what an undefined term covers, whether something is cumulative.
- Never pad to reach a number. If only two readings are plausible, give two.
- A reading must be one that the text's own words leave open. Never propose a reading that denies something the text plainly states.
- Rules are tried in order and the first rule whose condition holds decides the outcome; "otherwise" is the outcome when no rule matches. Order matters: put exceptions before general rules.
- Every input named in a condition must be in the vocabulary, every "then" and "otherwise" must be one of the outcomes, and every value must have the input's type (for an enum, one of its listed values). Use lt/le/gt/ge only on int inputs.
- id: "A", "B", "C" and so on. title: under 60 characters, naming what makes this reading different. summary: one or two plain sentences.
- basis: the exact words of the requirement this reading rests on, copied character for character as kind "issue" with a short quote. Words from a linked issue use kind "linked-issue" with that issue's key. If the reading rests on something the text does not say, add a basis of kind "assumption" with the assumption in plain words. Never paraphrase inside a quote.

Every field of emit_extraction is a plain JSON value at the level the tool schema shows: never put a JSON-encoded string where an object or list belongs.`;

export function userMessage(text: string): string {
  return `Requirement text:\n<requirement>\n${text}\n</requirement>`;
}

/** The issue and its linked issues. Linked issues are context: the requirement is the issue itself. */
export function sourcesMessage(sources: SourceText[]): string {
  return sources
    .map((s) =>
      s.kind === "issue"
        ? userMessage(s.text)
        : `Linked issue ${s.key} (context for the requirement; quote it as kind "linked-issue" with key "${s.key}"):\n<linked-issue key="${s.key}">\n${s.text}\n</linked-issue>`,
    )
    .join("\n\n");
}

/** Appended on the one retry after a validation failure (DESIGN.md §10.1). */
export function retryMessage(previous: unknown, errors: string[]): string {
  return `Your previous call to emit_extraction was rejected by the validator.\n\nYour previous arguments:\n${JSON.stringify(previous)}\n\nErrors:\n${errors.map((e) => `- ${e}`).join("\n")}\n\nCall emit_extraction again with a corrected, complete extraction.`;
}
