// Replay (T-24, DESIGN.md §3 step 10): which approved examples of a linked issue's contract a new issue would change.
//
// The model proposes, code decides. A constrained extraction asks the model for ONE reading of the new issue written
// over the contract's own vocabulary (no vocabulary of its own: same input names, kinds, ranges and outcomes), or
// supported=false with a reason. The core validator checks it against that exact vocabulary; anything else is drift
// and is refused. `replay` in src/core then computes which approved examples change. Nothing from the model is stored
// or shown before it validates.
//
// startReplay runs in the resolver, as the user: it reads both issues with the user's permissions and proves the
// contract issue is linked to the new one and readable. It answers from the cache when it can; on a miss it queues
// a `kind: "replay"` event on the existing extraction queue. runReplay is the consumer's body for that event: it
// never throws, acts only if the record still names this exact event, and never overwrites a newer run.
// Pure: takes a Kv, a Jira read and a model call, so replay.test.ts runs it on memoryKv() with a stubbed model.
import { createHash } from "node:crypto";
import { describeScenario, replay, validateExtraction } from "../core/index";
import type { Cond, Contract, Interpretation, SourceText, Vocabulary } from "../core/index";
import type { Message, ToolSchema } from "@forge/llm";
import { EMIT_EXTRACTION_TOOL } from "../llm/schema";
import type { Kv } from "../store/kv";
import type { ContractRecord } from "../store/session";
import { MESSAGES, MODEL, modelErrorMessage } from "./job";
import type { CallModel } from "./job";
import { adfToText, hashSources, issueText, truncate } from "./sources";
import type { FetchIssue } from "./sources";

/** Part of every cache key: a prompt change never serves an answer to the old prompt. */
export const REPLAY_PROMPT_VERSION = "replay-1";
/** Same as job.ts: a run still in flight after this long was killed by the consumer timeout (900 s). */
const STALE_MS = 16 * 60 * 1000;
/** Linked issues looked up for a contract when the panel opens. */
const MAX_CANDIDATES = 10;
const KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;

export const REPLAY_MESSAGES = {
  quota: "Fork's hourly analysis budget is used up. Try the check again after the hour.",
  invalid: "Fork could not express this issue in the terms of the approved contract, even on a second try. Try again.",
  error: "Fork could not get an answer from the model. Try the check again.",
  queue: "Fork could not start the check. Try again.",
  stopped: "The check stopped without an answer. Run it again.",
  missing: "The saved result of this check could not be found. Run it again.",
};

export type ReplayStatus = "queued" | "running" | "done" | "failed";
/** `replay:{issueKey}:{otherKey}`: the newest check of issueKey against otherKey's contract. */
export type ReplayRecord = {
  status: ReplayStatus;
  otherKey: string;
  startedAt: string;
  by: string;
  /** hashSources of [this issue, the contract issue] as read when the check started. */
  textHash: string;
  /** The contract's approvedAt the check ran against. */
  approvedAt: string;
  /** `replayx:{cacheKey}` holds the validated answer. */
  cacheKey: string;
  error?: string;
  from?: "cache" | "model";
};

/** `replayx:{cacheKey}`: the validated constrained extraction. */
export type StoredReplay = (
  | { supported: true; interpretation: Interpretation; warnings?: string[] }
  | { supported: false; reason: string }
) & { model?: string; at?: string };

/** Pushed on the extraction queue. Field names differ from JobEvent's on purpose: runExtraction ignores it. */
export type ReplayEvent = {
  kind: "replay";
  issueKey: string;
  otherKey: string;
  startedAt: string;
  cacheKey: string;
  sources: SourceText[];
  contract: Contract;
};

export const replayKey = (issueKey: string, otherKey: string) => `replay:${issueKey}:${otherKey}`;
const resultKey = (cacheKey: string) => `replayx:${cacheKey}`;
const contractKey = (issueKey: string) => `contract:${issueKey}`;

export function isReplayEvent(x: unknown): x is ReplayEvent {
  return !!x && typeof x === "object" && (x as { kind?: unknown }).kind === "replay";
}

/** A refused request; the resolver turns it into { error: code, message }. */
export class ReplayRefusal extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function cacheKeyOf(textHash: string, c: ContractRecord): string {
  return createHash("sha256").update(`${REPLAY_PROMPT_VERSION}\n${textHash}\n${c.sourceHash}\n${c.approvedAt}`).digest("hex");
}

// ---------- reading Jira (as the user, through the injected fetch) ----------

type IssueBody = {
  fields?: {
    summary?: string;
    description?: unknown;
    issuelinks?: { inwardIssue?: { key?: string }; outwardIssue?: { key?: string } }[];
  };
};

export function textOf(body: unknown): string {
  const f = (body as IssueBody | undefined)?.fields ?? {};
  return issueText(f.summary ?? "", f.description ? adfToText(f.description) : "");
}

function linkedKeys(body: unknown, self: string): string[] {
  const links = (body as IssueBody | undefined)?.fields?.issuelinks ?? [];
  return [...new Set(links.map((l) => l.inwardIssue?.key ?? l.outwardIssue?.key).filter((k): k is string => !!k && k !== self))];
}

/** The two texts the check reads, in a fixed order, so the hash names exactly this pair. */
export function pairSources(issue: string, otherKey: string, other: string): SourceText[] {
  return truncate([{ kind: "issue", text: issue }, { kind: "linked-issue", key: otherKey, text: other }], []);
}

// ---------- the view the panel and compare_behavior share ----------

export type ReplayView = {
  otherKey: string;
  /** none: never run (or the contract was approved again since). */
  status: "none" | "running" | "failed" | "unsupported" | "done";
  /** A text changed since the check, or the contract was approved again. */
  stale: boolean;
  /** failed: the error. unsupported: the model's reason. */
  message?: string;
  from?: "cache" | "model";
  startedAt?: string;
  total?: number;
  changed?: { text: string; was: string; now: string }[];
  unchanged?: { text: string; outcome: string }[];
};

/** One check's view. `textHash` is the pair as read now; it decides staleness. Never calls Jira or the model. */
export async function viewFor(kv: Kv, issueKey: string, otherKey: string, c: ContractRecord, textHash: string, now = new Date()): Promise<ReplayView> {
  const rec = await kv.get<ReplayRecord>(replayKey(issueKey, otherKey));
  if (!rec) return { otherKey, status: "none", stale: false };
  // Approved again: the stored reading may be over another vocabulary, so it is never evaluated.
  if (rec.approvedAt !== c.approvedAt) return { otherKey, status: "none", stale: true };
  const stale = rec.textHash !== textHash;
  const base = { otherKey, stale, startedAt: rec.startedAt };
  if (rec.status === "queued" || rec.status === "running") {
    if (now.getTime() - Date.parse(rec.startedAt) < STALE_MS) return { ...base, status: "running" };
    return { ...base, status: "failed", message: REPLAY_MESSAGES.stopped };
  }
  if (rec.status === "failed") return { ...base, status: "failed", message: rec.error ?? REPLAY_MESSAGES.error };
  const stored = await kv.get<StoredReplay>(resultKey(rec.cacheKey));
  if (!stored) return { ...base, status: "failed", message: REPLAY_MESSAGES.missing };
  const from = rec.from ? { from: rec.from } : {};
  if (!stored.supported) return { ...base, ...from, status: "unsupported", message: stored.reason };
  const v = c.contract.vocabulary;
  const r = replay(c.contract, stored.interpretation);
  return {
    ...base,
    ...from,
    status: "done",
    total: c.contract.examples.length,
    changed: r.changed.map((x) => ({ text: describeScenario(v, x.example.scenario), was: x.example.outcome, now: x.now })),
    unchanged: r.unchanged.map((e) => ({ text: describeScenario(v, e.scenario), outcome: e.outcome })),
  };
}

/**
 * For the panel: one view per linked issue that has an approved contract and that the user can read. Reads this
 * issue (one Jira call) and each linked issue that has a contract (one call each). Empty when none qualifies.
 */
export async function replayViews(deps: { kv: Kv; fetchIssue: FetchIssue; now?: Date }, issueKey: string): Promise<ReplayView[]> {
  const r = await deps.fetchIssue(issueKey, "summary,description,issuelinks");
  if (r.status !== 200) return [];
  const keys = linkedKeys(r.body, issueKey).slice(0, MAX_CANDIDATES);
  const contracts = await Promise.all(keys.map((k) => deps.kv.get<ContractRecord>(contractKey(k))));
  const views: ReplayView[] = [];
  for (const [n, k] of keys.entries()) {
    const c = contracts[n];
    if (!c) continue;
    const o = await deps.fetchIssue(k, "summary,description");
    if (o.status !== 200) continue; // the user cannot open it: not offered, nothing shown
    views.push(await viewFor(deps.kv, issueKey, k, c, hashSources(pairSources(textOf(r.body), k, textOf(o.body))), deps.now));
  }
  return views;
}

// ---------- starting a check (resolver, as the user) ----------

export async function startReplay(
  deps: { kv: Kv; fetchIssue: FetchIssue; push: (e: ReplayEvent) => Promise<void>; now?: () => Date; log?: (m: string) => void },
  issueKey: string,
  rawOther: unknown,
  accountId: string,
): Promise<ReplayRecord> {
  const { kv } = deps;
  const log = deps.log ?? console.log;
  const now = (deps.now ?? (() => new Date()))();
  const otherKey = typeof rawOther === "string" ? rawOther.trim().toUpperCase() : "";
  if (!KEY_RE.test(otherKey) || otherKey === issueKey) throw new ReplayRefusal("bad-issue-key", "Choose a linked issue to check against.");

  const r = await deps.fetchIssue(issueKey, "summary,description,issuelinks");
  if (r.status !== 200) throw new ReplayRefusal("no-access", `Fork could not read ${issueKey}. Check that you can open it, then try again.`);
  if (!linkedKeys(r.body, issueKey).includes(otherKey)) {
    throw new ReplayRefusal("not-linked", `${otherKey} is not linked to ${issueKey}. Link the two issues, then try again.`);
  }
  const o = await deps.fetchIssue(otherKey, "summary,description");
  if (o.status !== 200) throw new ReplayRefusal("no-access", `Fork could not read ${otherKey} as you, so it cannot check against it.`);

  // Only after both reads as the user, so the answer never reveals whether an issue the user cannot open has a contract.
  const c = await kv.get<ContractRecord>(contractKey(otherKey));
  if (!c) throw new ReplayRefusal("no-contract", `${otherKey} has no approved behaviour contract yet.`);

  const sources = pairSources(textOf(r.body), otherKey, textOf(o.body));
  const textHash = hashSources(sources);
  const cacheKey = cacheKeyOf(textHash, c);
  const startedAt = now.toISOString();
  const key = replayKey(issueKey, otherKey);
  const save = async (rec: ReplayRecord) => (await kv.set(key, rec), rec);
  const base: ReplayRecord = { status: "queued", otherKey, startedAt, by: accountId, textHash, approvedAt: c.approvedAt, cacheKey };

  const prev = await kv.get<ReplayRecord>(key);
  const inFlight = prev && prev.cacheKey === cacheKey && (prev.status === "queued" || prev.status === "running");
  if (inFlight && now.getTime() - Date.parse(prev.startedAt) < STALE_MS) return prev;

  if (await kv.get<StoredReplay>(resultKey(cacheKey))) {
    log(`fork: replay ${issueKey} vs ${otherKey} cache hit ${cacheKey.slice(0, 12)}; no model call`);
    return save({ ...base, status: "done", from: "cache" });
  }

  const rec = await save(base);
  try {
    await deps.push({ kind: "replay", issueKey, otherKey, startedAt, cacheKey, sources, contract: c.contract });
  } catch (err) {
    log(`fork: replay queue push for ${issueKey} failed: ${(err as Error).message}`);
    return save({ ...rec, status: "failed", error: REPLAY_MESSAGES.queue });
  }
  return rec;
}

// ---------- the consumer's body ----------

export async function runReplay(deps: { kv: Kv; call: CallModel; now?: () => Date; log?: (m: string) => void }, e: ReplayEvent): Promise<void> {
  const { kv } = deps;
  const log = deps.log ?? console.log;
  const now = () => (deps.now ?? (() => new Date()))().toISOString();
  const key = replayKey(e.issueKey, e.otherKey);
  try {
    const rec = await kv.get<ReplayRecord>(key);
    // Redelivered, superseded by a newer check, or already finished: do nothing, pay nothing.
    if (!rec || rec.status !== "queued" || rec.startedAt !== e.startedAt || rec.cacheKey !== e.cacheKey) {
      log(`fork: ignoring replay event for ${e.issueKey} vs ${e.otherKey} (${rec?.status ?? "missing"})`);
      return;
    }
    const finish = async (patch: Partial<ReplayRecord>) => {
      const cur = await kv.get<ReplayRecord>(key);
      if (cur && cur.startedAt !== e.startedAt) return log(`fork: replay ${e.issueKey} superseded; result kept in cache only`);
      await kv.set(key, { ...rec, ...patch });
    };
    await finish({ status: "running" });

    if (await kv.get<StoredReplay>(resultKey(e.cacheKey))) {
      await finish({ status: "done", from: "cache" });
      return;
    }

    const messages: Message[] = [
      { role: "system", content: REPLAY_SYSTEM_PROMPT },
      { role: "user", content: replayMessage(e.contract, e.sources, e.otherKey) },
    ];
    for (let attempt = 1; attempt <= 2; attempt++) {
      let args: unknown;
      try {
        ({ args } = await deps.call(MODEL, messages));
      } catch (err) {
        const m = modelErrorMessage(err);
        log(`fork: replay model call for ${e.issueKey} failed: ${String((err as Error)?.message ?? err)}`);
        await finish({ status: "failed", error: m === MESSAGES.quota ? REPLAY_MESSAGES.quota : m === MESSAGES.busy ? MESSAGES.busy : REPLAY_MESSAGES.error });
        return;
      }
      const v = validateReplay(args, e.contract.vocabulary, e.sources);
      if (v.ok) {
        await kv.set(resultKey(e.cacheKey), { ...v.value, model: MODEL, at: now() } satisfies StoredReplay);
        await finish({ status: "done", from: "model" });
        log(`fork: replay ${e.issueKey} vs ${e.otherKey} done on attempt ${attempt} (${v.value.supported ? "supported" : "unsupported"})`);
        return;
      }
      log(`fork: replay ${e.issueKey} attempt ${attempt} invalid: ${v.errors.slice(0, 5).join(" | ")}`);
      messages.push({ role: "user", content: replayRetryMessage(args, v.errors) });
    }
    await finish({ status: "failed", error: REPLAY_MESSAGES.invalid });
  } catch (err) {
    // Storage failed. Swallow it: a throw would redeliver the event and pay for the model again.
    log(`fork: replay consumer error for ${e.issueKey}: ${String((err as Error)?.message ?? err)}`);
    try {
      const rec = await kv.get<ReplayRecord>(key);
      if (rec && rec.startedAt === e.startedAt) await kv.set(key, { ...rec, status: "failed", error: REPLAY_MESSAGES.error });
    } catch {
      /* nothing more to do */
    }
  }
}

// ---------- validation: one reading over the contract's exact vocabulary ----------

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const ID = "R";
const FILLER_ID = "__filler";

/** A trivially valid second reading: the core validator wants 2 to 6, the replay has one. Never stored. */
function filler(v: Vocabulary): unknown {
  const i = v.inputs[0];
  const value = i.kind === "enum" ? i.values[0] : i.kind === "bool" ? true : i.min;
  return {
    id: FILLER_ID, title: "filler", summary: "filler", otherwise: v.outcomes[0],
    rules: [{ when: { input: i.name, op: "eq", value }, then: v.outcomes[0] }],
    basis: [{ kind: "assumption", text: "filler" }],
  };
}

function outOfRange(c: Cond, v: Vocabulary, errors: string[]): void {
  if ("all" in c) return c.all.forEach((x) => outOfRange(x, v, errors));
  if ("any" in c) return c.any.forEach((x) => outOfRange(x, v, errors));
  if ("not" in c) return outOfRange(c.not, v, errors);
  const i = v.inputs.find((x) => x.name === c.input);
  if (i?.kind === "int" && typeof c.value === "number" && (c.value < i.min || c.value > i.max)) {
    errors.push(
      `The reading compares "${i.name}" with ${c.value}, outside the contract's range ${i.min} to ${i.max}. The contract cannot express that; ` +
        "if the new requirement needs it, call emit_replay with supported=false and say why.",
    );
  }
}

/**
 * Validates the model's answer against the contract's exact vocabulary with the core validator. The answer carries
 * no vocabulary of its own, so an unknown input, a wrong kind or enum value, or an outcome the contract does not
 * have is an error; so is a number outside an input's range.
 */
export function validateReplay(
  raw: unknown,
  v: Vocabulary,
  sources: SourceText[],
): { ok: true; value: { supported: true; interpretation: Interpretation } | { supported: false; reason: string }; warnings: string[] } | { ok: false; errors: string[] } {
  if (!isObj(raw) || typeof raw.supported !== "boolean") return { ok: false, errors: ["The answer must be an object with `supported` set to true or false."] };
  if (!raw.supported) {
    return typeof raw.reason === "string" && raw.reason.trim()
      ? { ok: true, value: { supported: false, reason: raw.reason.trim() }, warnings: [] }
      : { ok: false, errors: ["An unsupported answer needs a non-empty `reason`."] };
  }
  if ("vocabulary" in raw) return { ok: false, errors: ["Do not send a vocabulary. Use the contract's inputs and outcomes exactly as given."] };
  if (!isObj(raw.interpretation)) return { ok: false, errors: ["`interpretation` must be one reading as a JSON object."] };
  const res = validateExtraction({ supported: true, vocabulary: v, interpretations: [{ ...raw.interpretation, id: ID }, filler(v)] }, sources);
  if (!res.ok) return { ok: false, errors: res.errors.map((e) => e.replaceAll(`Interpretation "${ID}"`, "The reading")) };
  if (!res.value.supported) return { ok: false, errors: ["The answer must be one reading."] }; // unreachable: supported was true
  const interpretation = res.value.interpretations.find((i) => i.id === ID)!;
  const errors: string[] = [];
  for (const r of interpretation.rules) outOfRange(r.when, v, errors);
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { supported: true, interpretation }, warnings: res.warnings.map((w) => w.replaceAll(`Interpretation "${ID}"`, "The reading")) };
}

// ---------- prompt and tool ----------

export const REPLAY_SYSTEM_PROMPT = `You check whether a new requirement changes behaviour that a team already approved.

You answer only by calling the tool emit_replay.

You get an approved behaviour contract: a fixed vocabulary (inputs and outcomes) and the examples the team approved, each a case with its agreed outcome. You also get the original requirement the contract was approved for, and a new requirement: the issue being checked.

If the new requirement can be written in the contract's vocabulary, write ONE reading: the complete rule as it stands once the new requirement is applied to the approved behaviour.
- Use only the contract's vocabulary: its exact input names, its enum values, true or false for yes/no inputs, whole numbers inside each number input's range, and only its listed outcomes. You cannot add, rename or remove an input or an outcome, and you cannot widen a range.
- Where the new requirement is silent, keep the approved behaviour: your rule must give the agreed outcome on every approved example the new requirement does not change.
- Where the new requirement changes something, follow the new requirement.
- Rules are tried in order and the first rule whose condition holds decides the outcome; "otherwise" applies when none holds. Put exceptions before general rules. Use lt/le/gt/ge only on number inputs.
- title: under 60 characters. summary: one or two plain sentences on what the new requirement changes.
- basis: the exact words of the new requirement as kind "issue", or of the original requirement as kind "linked-issue" with its key. Mark anything else as kind "assumption". Never paraphrase inside a quote.

Call emit_replay with supported=false and a reason in one or two plain sentences when the new requirement cannot be written in this vocabulary: it is about something else, or it needs a fact that is not one of the inputs, an outcome that is not listed, or a number outside an input's range. Write the reason for a person: use the inputs' labels, never their names. Never force it into the vocabulary.

Every field of emit_replay is a plain JSON value: never put a JSON-encoded string where an object or list belongs.`;

const inputLine = (i: Vocabulary["inputs"][number]) =>
  `- ${i.name} (${i.label}): ${
    i.kind === "bool" ? "true or false" : i.kind === "enum" ? `one of ${i.values.map((x) => JSON.stringify(x)).join(", ")}` : `a whole number from ${i.min} to ${i.max}`
  }`;

export function replayMessage(contract: Contract, sources: SourceText[], otherKey: string): string {
  const v = contract.vocabulary;
  const issue = sources.find((s) => s.kind === "issue")?.text ?? "";
  const original = sources.find((s) => s.kind === "linked-issue")?.text ?? "";
  const examples = contract.examples.map((e, n) => `${n + 1}. ${JSON.stringify(e.scenario)} → ${JSON.stringify(e.outcome)}${e.note ? ` (team note: ${e.note})` : ""}`);
  return [
    `The approved behaviour contract of ${otherKey}.`,
    `Inputs:\n${v.inputs.map(inputLine).join("\n")}`,
    `Outcomes: ${v.outcomes.map((o) => JSON.stringify(o)).join(", ")}`,
    `Approved examples (input values → agreed outcome):\n${examples.join("\n")}`,
    `The original requirement, ${otherKey} (quote it as kind "linked-issue" with key "${otherKey}"):\n<linked-issue key="${otherKey}">\n${original}\n</linked-issue>`,
    `The new requirement, the issue being checked (quote it as kind "issue"):\n<requirement>\n${issue}\n</requirement>`,
  ].join("\n\n");
}

export function replayRetryMessage(previous: unknown, errors: string[]): string {
  return `Your previous call to emit_replay was rejected by the validator.\n\nYour previous arguments:\n${JSON.stringify(previous)}\n\nErrors:\n${errors.map((e) => `- ${e}`).join("\n")}\n\nCall emit_replay again with a corrected, complete answer.`;
}

// The interpretation schema is the extraction tool's own, so the two can never drift apart.
const extractionParams = EMIT_EXTRACTION_TOOL.function.parameters as { $defs: unknown; properties: { interpretations: { items: Record<string, unknown> } } };

export const EMIT_REPLAY_TOOL: ToolSchema = {
  type: "function",
  function: {
    name: "emit_replay",
    description:
      "Return either supported=false with a reason, or ONE reading of the new requirement written as rules over the approved contract's inputs and outcomes exactly.",
    parameters: {
      type: "object",
      additionalProperties: false,
      $defs: extractionParams.$defs,
      required: ["supported"],
      properties: {
        supported: { type: "boolean", description: "false when the new requirement cannot be written in the contract's vocabulary." },
        reason: { type: "string", description: "Only when supported is false: why, in one or two plain sentences." },
        interpretation: {
          ...extractionParams.properties.interpretations.items,
          description: "Only when supported is true. One reading as a JSON object, not a string, over the contract's inputs and outcomes exactly.",
        },
      },
    },
  },
};
