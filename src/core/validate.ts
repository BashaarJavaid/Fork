import { scenarioCount } from "./evaluate";
import type { Basis, Cond, Extraction, InputDef, Interpretation, Rule, SourceText, Vocabulary } from "./types";

export const MAX_SCENARIOS = 20000;
const MAX_DEPTH = 4;
const OPS = ["eq", "ne", "lt", "le", "gt", "ge"];

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const isInt = (x: unknown): x is number => Number.isInteger(x);
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const countOk = (x: unknown, lo: number, hi: number): x is unknown[] => Array.isArray(x) && x.length >= lo && x.length <= hi;
const dupes = (xs: string[]) => xs.filter((x, n) => xs.indexOf(x) !== n);

function checkVocabulary(raw: unknown, errors: string[]): Vocabulary | null {
  if (!isObj(raw)) {
    errors.push("`vocabulary` must be an object with `inputs` and `outcomes`.");
    return null;
  }
  const inputs: InputDef[] = [];
  if (!countOk(raw.inputs, 1, 6)) errors.push("`vocabulary.inputs` must be a list of 1 to 6 inputs.");
  else raw.inputs.forEach((x, n) => {
    const at = `Input ${n + 1}`;
    if (!isObj(x) || !isStr(x.name) || !isStr(x.label)) {
      errors.push(`${at} needs a non-empty \`name\` and \`label\`.`);
      return;
    }
    const { name, label } = x;
    if (x.kind === "bool") inputs.push({ name, label, kind: "bool" });
    else if (x.kind === "enum") {
      if (!countOk(x.values, 2, 6) || !x.values.every(isStr) || dupes(x.values as string[]).length)
        errors.push(`Input "${name}" is an enum, so \`values\` must be 2 to 6 distinct non-empty strings.`);
      else inputs.push({ name, label, kind: "enum", values: [...(x.values as string[])] });
    } else if (x.kind === "int") {
      if (!isInt(x.min) || !isInt(x.max) || x.min >= x.max) {
        errors.push(`Input "${name}" is an int, so \`min\` and \`max\` must be integers with min below max.`);
        return;
      }
      const { min, max } = x;
      if (!countOk(x.boundaries, 1, 3) || !x.boundaries.every(isInt)) {
        errors.push(`Input "${name}" needs \`boundaries\`: 1 to 3 integers.`);
        return;
      }
      const outside = (x.boundaries as number[]).filter((b) => b < min || b > max);
      if (outside.length) errors.push(`Input "${name}" has boundary ${outside.join(", ")} outside its range ${min} to ${max}.`);
      else inputs.push({ name, label, kind: "int", min, max, boundaries: [...(x.boundaries as number[])] });
    } else errors.push(`Input "${name}" has kind ${JSON.stringify(x.kind)}; use "enum", "bool" or "int".`);
  });
  for (const d of dupes(inputs.map((i) => i.name))) errors.push(`Input name "${d}" is used more than once; names must be unique.`);

  let outcomes: string[] = [];
  if (!countOk(raw.outcomes, 2, 4) || !raw.outcomes.every(isStr)) errors.push("`vocabulary.outcomes` must be 2 to 4 non-empty strings.");
  else {
    outcomes = [...(raw.outcomes as string[])];
    for (const d of dupes(outcomes)) errors.push(`Outcome "${d}" is listed more than once.`);
  }
  return errors.length ? null : { inputs, outcomes };
}

function checkCond(c: unknown, v: Vocabulary, at: string, depth: number, errors: string[]): Cond | null {
  if (depth > MAX_DEPTH) {
    errors.push(`${at}: conditions are nested more than ${MAX_DEPTH} deep; flatten them.`);
    return null;
  }
  if (!isObj(c)) {
    errors.push(`${at}: a condition must be an object with \`all\`, \`any\`, \`not\` or \`input\`.`);
    return null;
  }
  for (const k of ["all", "any"] as const) {
    if (!(k in c)) continue;
    const list = c[k];
    if (!Array.isArray(list) || list.length === 0) {
      errors.push(`${at}: \`${k}\` must be a non-empty list of conditions.`);
      return null;
    }
    const subs = list.map((x) => checkCond(x, v, at, depth + 1, errors));
    return subs.every((x) => x) ? ({ [k]: subs } as Cond) : null;
  }
  if ("not" in c) {
    const sub = checkCond(c.not, v, at, depth + 1, errors);
    return sub && { not: sub };
  }
  const input = v.inputs.find((i) => i.name === c.input);
  if (!input) {
    errors.push(`${at}: unknown input ${JSON.stringify(c.input)}; use one of ${v.inputs.map((i) => `"${i.name}"`).join(", ")}.`);
    return null;
  }
  const op = c.op as string;
  if (!OPS.includes(op)) {
    errors.push(`${at}: unknown op ${JSON.stringify(c.op)}; use eq, ne, lt, le, gt or ge.`);
    return null;
  }
  if (input.kind !== "int" && !["eq", "ne"].includes(op)) {
    errors.push(`${at}: op "${op}" only works on int inputs; "${input.name}" is ${input.kind}, so use eq or ne.`);
    return null;
  }
  const value = c.value;
  const ok =
    input.kind === "int" ? isInt(value)
    : input.kind === "bool" ? typeof value === "boolean"
    : typeof value === "string" && input.values.includes(value);
  if (!ok) {
    const want =
      input.kind === "int" ? "an integer"
      : input.kind === "bool" ? "true or false"
      : `one of ${input.values.map((x) => `"${x}"`).join(", ")}`;
    errors.push(`${at}: value ${JSON.stringify(value)} for "${input.name}" must be ${want}.`);
    return null;
  }
  return { input: input.name, op: op as "eq", value: value as string | number | boolean };
}

function checkBasis(b: unknown, sources: SourceText[], at: string, errors: string[], warnings: string[]): Basis | null {
  if (!isObj(b)) {
    errors.push(`${at}: each basis must be an object.`);
    return null;
  }
  if (b.kind === "assumption") {
    if (isStr(b.text)) return { kind: "assumption", text: b.text };
    errors.push(`${at}: an assumption basis needs a non-empty \`text\`.`);
    return null;
  }
  if (b.kind !== "issue" && b.kind !== "linked-issue") {
    errors.push(`${at}: basis kind ${JSON.stringify(b.kind)} must be "issue", "linked-issue" or "assumption".`);
    return null;
  }
  if (!isStr(b.quote) || (b.kind === "linked-issue" && !isStr(b.key))) {
    errors.push(`${at}: a ${b.kind} basis needs a non-empty \`quote\`${b.kind === "linked-issue" ? " and `key`" : ""}.`);
    return null;
  }
  const quote = b.quote;
  const key = b.kind === "linked-issue" ? (b.key as string) : null;
  const where = key ? `linked issue ${key}` : "the issue";
  const found = sources.some(
    (s) => (key ? s.kind === "linked-issue" && s.key === key : s.kind === "issue") && norm(s.text).includes(norm(quote)),
  );
  if (found) return key ? { kind: "linked-issue", key, quote } : { kind: "issue", quote };
  warnings.push(`${at}: the quote "${quote}" is not in ${where}; it was downgraded to an assumption.`);
  return { kind: "assumption", text: `Not found in ${where}: "${quote}"` };
}

function checkInterpretation(
  x: unknown, n: number, v: Vocabulary, sources: SourceText[], errors: string[], warnings: string[],
): Interpretation | null {
  if (!isObj(x)) {
    errors.push(`Interpretation ${n + 1} must be an object.`);
    return null;
  }
  const at = isStr(x.id) ? `Interpretation "${x.id}"` : `Interpretation ${n + 1}`;
  const before = errors.length;
  if (!isStr(x.id)) errors.push(`${at} needs a non-empty \`id\` such as "A".`);
  if (!isStr(x.title) || x.title.length >= 60) errors.push(`${at} needs a \`title\` under 60 characters.`);
  if (!isStr(x.summary)) errors.push(`${at} needs a \`summary\` in plain words.`);
  const outcomeOk = (o: unknown) => typeof o === "string" && v.outcomes.includes(o);
  const outcomeList = v.outcomes.map((o) => `"${o}"`).join(", ");

  const rules: Rule[] = [];
  if (!countOk(x.rules, 1, 12)) errors.push(`${at} needs \`rules\`: a list of 1 to 12 rules.`);
  else x.rules.forEach((r, k) => {
    const rat = `${at}, rule ${k + 1}`;
    if (!isObj(r)) {
      errors.push(`${rat} must be an object with \`when\` and \`then\`.`);
      return;
    }
    const when = checkCond(r.when, v, rat, 1, errors);
    if (!outcomeOk(r.then)) errors.push(`${rat}: outcome ${JSON.stringify(r.then)} is not in the vocabulary; use one of ${outcomeList}.`);
    else if (when) rules.push({ when, then: r.then as string });
  });
  if (!outcomeOk(x.otherwise)) errors.push(`${at}: \`otherwise\` outcome ${JSON.stringify(x.otherwise)} is not in the vocabulary; use one of ${outcomeList}.`);

  const basis: Basis[] = [];
  if (!Array.isArray(x.basis) || x.basis.length === 0) errors.push(`${at} needs at least one \`basis\` entry.`);
  else x.basis.forEach((b, k) => {
    const got = checkBasis(b, sources, `${at}, basis ${k + 1}`, errors, warnings);
    if (got) basis.push(got);
  });

  if (errors.length > before) return null;
  return {
    id: x.id as string, title: x.title as string, summary: x.summary as string,
    rules, otherwise: x.otherwise as string, basis,
  };
}

export function validateExtraction(
  raw: unknown,
  sources: SourceText[],
): { ok: true; value: Extraction; warnings: string[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObj(raw) || typeof raw.supported !== "boolean") {
    return { ok: false, errors: ["The extraction must be an object with `supported` set to true or false."] };
  }
  if (!raw.supported) {
    return isStr(raw.reason)
      ? { ok: true, value: { supported: false, reason: raw.reason }, warnings }
      : { ok: false, errors: ["An unsupported extraction needs a non-empty `reason`."] };
  }

  const vocabulary = checkVocabulary(raw.vocabulary, errors);
  if (!vocabulary) return { ok: false, errors };
  const count = scenarioCount(vocabulary);
  if (count > MAX_SCENARIOS) {
    errors.push(`The vocabulary gives ${count} scenarios, over the limit of ${MAX_SCENARIOS}; use fewer inputs, enum values or boundaries.`);
  }

  const interpretations: Interpretation[] = [];
  if (!countOk(raw.interpretations, 2, 6)) errors.push("`interpretations` must be a list of 2 to 6 interpretations.");
  else raw.interpretations.forEach((x, n) => {
    const got = checkInterpretation(x, n, vocabulary, sources, errors, warnings);
    if (got) interpretations.push(got);
  });
  for (const d of dupes(interpretations.map((i) => i.id))) errors.push(`Interpretation id "${d}" is used more than once; ids must be unique.`);

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { supported: true, vocabulary, interpretations }, warnings };
}
