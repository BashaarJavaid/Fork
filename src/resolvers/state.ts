// The one object `getState` returns (DESIGN.md §7). Pure: takes a Kv, so tests use memoryKv(). No @forge imports,
// so the frontend can `import type` from here without pulling the backend into its bundle.
// T-21 and T-22 extend PanelState; keep it one shape.
import { distinguish, toGherkin } from "../core/index";
import type { Interpretation, Vocabulary } from "../core/index";
import type { JobRecord } from "../extract/job";
import { SAMPLES } from "../extract/samples";
import type { Kv } from "../store/kv";
import { Refusal, SEATS, claimSeat, createSession, readState, submitVotes } from "../store/session";
import type { ContractRecord, ContractView, Mode, SessionView, StoredExtraction } from "../store/session";
import type { Seat } from "../core/index";

/** Same limit as job.ts (not exported there): a job still in flight after this long was killed by the consumer timeout. */
const STALE_MS = 16 * 60 * 1000;

export const STALE_MESSAGE = "The analysis stopped without an answer. Try Analyze again.";
export const MISSING_MESSAGE = "The stored analysis could not be found. Try Analyze again.";

export type AnalysisView =
  | {
      supported: true;
      vocabulary: Vocabulary;
      interpretations: Interpretation[];
      /** From distinguish() on this extraction: scenarios enumerated, scenarios where readings differ, questions chosen. */
      stats: { total: number; divergent: number; questions: number; equivalent: [string, string][] };
    }
  | { supported: false; reason: string };

export type PanelState = {
  issueKey: string;
  /** The caller's own account id (from the resolver context), so the panel knows which seat is theirs. */
  accountId: string;
  /**
   * `job:{issueKey}`, or null before the first Analyze. `hash` is the source text the analysis was made from
   * (T-22's textChanged compares against it); `from` says whether it came from a sample, the cache or the model.
   * A dead in-flight job, or a done job whose extraction is missing, is shown as `failed`.
   */
  job: JobRecord | null;
  /** Present only when the job is done. */
  analysis: AnalysisView | null;
  /** From readState (src/store/session.ts): the session, with answers only where the caller may see them, and the contract. */
  session: SessionView | null;
  contract: ContractView | null;
  samples: { id: string; title: string }[];
};

/** What every resolver returns instead of throwing. */
export type Failure = { error: string; message: string };

export async function buildState(kv: Kv, issueKey: string, accountId: string, now: Date = new Date()): Promise<PanelState> {
  const [stored, { session, contract }] = await Promise.all([
    kv.get<JobRecord>(`job:${issueKey}`),
    readState(kv, issueKey, accountId),
  ]);
  let job = stored ?? null;
  let analysis: AnalysisView | null = null;

  if (job && (job.status === "queued" || job.status === "running") && now.getTime() - Date.parse(job.startedAt) >= STALE_MS) {
    job = { ...job, status: "failed", error: STALE_MESSAGE };
  }
  if (job?.status === "done") {
    const ex = job.hash ? await kv.get<StoredExtraction>(`extraction:${job.hash}`) : undefined;
    if (!ex) job = { ...job, status: "failed", error: MISSING_MESSAGE };
    else if (!ex.supported) analysis = { supported: false, reason: ex.reason };
    else {
      const d = distinguish(ex.vocabulary, ex.interpretations);
      analysis = {
        supported: true,
        vocabulary: ex.vocabulary,
        interpretations: ex.interpretations,
        stats: { total: d.total, divergent: d.divergent, questions: d.questions.length, equivalent: d.equivalent },
      };
    }
  }

  return {
    issueKey,
    accountId,
    job,
    analysis,
    session,
    contract,
    samples: SAMPLES.map((s) => ({ id: s.id, title: s.title })),
  };
}

/**
 * Hides quotes taken from linked issues the viewer cannot open: the stored readings are shared by everyone who sees
 * this issue, and whoever clicked Analyze may see more than the viewer. Fails closed: a check that throws hides the quote.
 * The reading's own title and summary stay: they are Fork's words, not the linked issue's.
 */
export async function maskLinked(state: PanelState, canSee: (issueKey: string) => Promise<boolean>): Promise<PanelState> {
  const lists = [state.analysis?.supported ? state.analysis.interpretations : [], state.session?.interpretations ?? []];
  const keys = new Set(lists.flat().flatMap((i) => i.basis.flatMap((b) => (b.kind === "linked-issue" ? [b.key] : []))));
  if (!keys.size) return state;
  const hidden = new Set<string>();
  await Promise.all([...keys].map(async (k) => void ((await canSee(k).catch(() => false)) || hidden.add(k))));
  if (!hidden.size) return state;
  const mask = <T extends { basis: Interpretation["basis"] }>(i: T): T => ({
    ...i,
    basis: i.basis.map((b) => (b.kind === "linked-issue" && hidden.has(b.key) ? { kind: "assumption" as const, text: "Based on a linked issue you cannot open." } : b)),
  });
  return {
    ...state,
    analysis: state.analysis?.supported ? { ...state.analysis, interpretations: state.analysis.interpretations.map(mask) } : state.analysis,
    session: state.session ? { ...state.session, interpretations: state.session.interpretations.map(mask) } : state.session,
  };
}

/**
 * The issue type for a created sample: the project's own types (team-managed projects have their own ids), from
 * GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes. Prefers a standard type (hierarchy level 0: Story,
 * Task, Bug), then any non-subtask type.
 */
export function pickIssueType(types: { id: string; subtask?: boolean; hierarchyLevel?: number }[]): string | undefined {
  return (types.find((t) => !t.subtask && t.hierarchyLevel === 0) ?? types.find((t) => !t.subtask))?.id;
}

// T-21: session actions. Payloads are checked here; identity and issue come from the resolver context.

/** A refusal raised by a resolver before the store is reached; shown to the panel like a store Refusal. */
export class BadRequest extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function parseMode(p: unknown): Mode {
  const m = (p as { mode?: unknown } | undefined)?.mode;
  if (m !== "team" && m !== "solo") throw new BadRequest("bad-mode", "Choose a team review or a solo review.");
  return m;
}

export function parseSeat(p: unknown): Seat {
  const s = (p as { seat?: unknown } | undefined)?.seat;
  if (typeof s !== "string" || !(SEATS as string[]).includes(s)) throw new BadRequest("bad-seat", "Choose Product, Engineering or QA.");
  return s as Seat;
}

export function parseAnswers(p: unknown): Record<string, string> {
  const a = (p as { answers?: unknown } | undefined)?.answers;
  const plain = !!a && typeof a === "object" && !Array.isArray(a) && Object.getPrototypeOf(a) === Object.prototype;
  if (!plain || Object.values(a as object).some((v) => typeof v !== "string")) {
    throw new BadRequest("bad-answers", "Answers must name one outcome per question.");
  }
  return { ...(a as Record<string, string>) };
}

/**
 * Starts a session from the done `job:{issueKey}` (its hash, never the payload's). If a session for this text
 * already exists (two people clicked at once), the caller simply gets it. Solo: the first seat is claimed at once.
 */
export async function startSession(kv: Kv, issueKey: string, accountId: string, mode: Mode): Promise<void> {
  const job = await kv.get<JobRecord>(`job:${issueKey}`);
  if (job?.status !== "done" || !job.hash) throw new BadRequest("no-analysis", "Analyze this requirement before starting a review.");
  try {
    await createSession(kv, { issueKey, accountId, mode, hash: job.hash });
  } catch (err) {
    if (err instanceof Refusal && err.code === "session-exists") return;
    throw err;
  }
  if (mode === "solo") await claimSeat(kv, issueKey, accountId, SEATS[0]);
}

/** Submits; in solo review the starter is then moved to the next unclaimed seat (D10). */
export async function submitAndAdvance(kv: Kv, issueKey: string, accountId: string, seat: Seat, answers: Record<string, string>) {
  const { session } = await submitVotes(kv, issueKey, accountId, seat, answers);
  if (session?.mode !== "solo" || session.startedBy !== accountId || session.status !== "voting") return;
  const next = SEATS.find((s) => !session.seats[s].accountId);
  // The submit is in; if this claim fails the panel offers "Answer as …" for the open seat instead.
  if (next) await claimSeat(kv, issueKey, accountId, next).catch(() => undefined);
}

// T-22: resolve, approve, export.

/** Longest note a resolve may carry; the panel says so under the note field. */
export const NOTE_MAX = 500;

export function parseResolve(p: unknown): { questionId: string; outcome: string; note: string } {
  const { questionId, outcome, note } = (p ?? {}) as { questionId?: unknown; outcome?: unknown; note?: unknown };
  if (typeof questionId !== "string" || !questionId) throw new BadRequest("bad-question", "Choose a question to resolve.");
  if (typeof outcome !== "string" || !outcome) throw new BadRequest("bad-outcome", "Pick an outcome.");
  if (note !== undefined && typeof note !== "string") throw new BadRequest("bad-note", "The note must be text.");
  const clean = (note ?? "").trim();
  if (clean.length > NOTE_MAX) throw new BadRequest("bad-note", `Keep the note under ${NOTE_MAX} characters.`);
  return { questionId, outcome, note: clean };
}

/**
 * The Gherkin for a stored contract: one Scenario per approved example. The Feature title is the issue key, so no
 * Jira read is needed. Pure; T-23's get_approved_test_cases imports this so the panel and the tool give the same text.
 */
export function contractGherkin(record: ContractRecord, issueKey: string): string {
  return toGherkin(record.contract, `Behaviour contract for ${issueKey}`);
}

/** `contract:{issueKey}` (DESIGN.md §6) as Gherkin, or a refusal when none is approved. */
export async function exportGherkin(kv: Kv, issueKey: string): Promise<string> {
  const record = await kv.get<ContractRecord>(`contract:${issueKey}`);
  if (!record) throw new BadRequest("no-contract", "No behaviour contract has been approved for this issue yet.");
  return contractGherkin(record, issueKey);
}
