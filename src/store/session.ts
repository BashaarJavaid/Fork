// Sessions, seats, blind votes, reveal, decisions and contracts (DESIGN.md §6, D9–D12).
// readState is the only function that returns answers; it is where secrecy lives.
import { agreement, buildContract, consistentWith, distinguish } from "../core/index";
import type { Contract, Extraction, Interpretation, Question, Seat, Vocabulary } from "../core/index";
import type { Kv } from "./kv";

export const SEATS: Seat[] = ["product", "engineering", "qa"];

export type Mode = "team" | "solo";
export type SessionStatus = "voting" | "revealed" | "resolved";
export type Decision = { outcome: string; note: string; by: string; at: string };

/** `session:{issueKey}`. Seat holders and submissions live in the `vote:` records, one per seat. */
export type SessionRecord = {
  hash: string;
  status: SessionStatus;
  mode: Mode;
  startedBy: string;
  vocabulary: Vocabulary;
  interpretations: Interpretation[];
  questions: Question[];
  stats: { total: number; divergent: number; equivalent: [string, string][] };
  revealedAt?: string;
  decisions: Record<string, Decision>;
};

/** `vote:{issueKey}:{seat}`. Created when the seat is claimed; `answers` is set once, on submit. */
export type VoteRecord = { by: string; at: string; answers?: Record<string, string>; submittedAt?: string };

/** `contract:{issueKey}` */
export type ContractRecord = { contract: Contract; approvedAt: string; approvedBy: string; sourceHash: string };

/** `extraction:{hash}`, written by T-11: the validated Extraction plus model id and timestamp. */
export type StoredExtraction = Extraction & { model?: string; at?: string };

export type RefusalCode =
  | "no-extraction" | "unsupported" | "session-exists" | "no-session"
  | "seat-taken" | "one-seat-per-account" | "solo-starter-only" | "not-your-seat" | "already-submitted"
  | "bad-answers" | "voting-closed"
  | "reveal-too-early" | "reveal-starter-only" | "not-revealed"
  | "unknown-question" | "bad-outcome" | "no-disagreement" | "unresolved";

/** The one way a session function refuses an action. A resolver catches it and shows `message`. */
export class Refusal extends Error {
  code: RefusalCode;
  constructor(code: RefusalCode, message: string) {
    super(message);
    this.name = "Refusal";
    this.code = code;
  }
}

export type SeatView = {
  accountId: string | null;
  submitted: boolean;
  /** Present only after reveal, or before reveal in team mode to the seat's own account. */
  answers?: Record<string, string>;
};

export type SessionView = SessionRecord & {
  seats: Record<Seat, SeatView>;
  /** Present only after reveal. */
  agreement?: { perQuestion: Record<string, boolean>; agreed: number; total: number };
  /** Present only after reveal: interpretation ids consistent with each submitted seat's answers. */
  matches?: Partial<Record<Seat, string[]>>;
};

export type ContractView = ContractRecord & { textChanged: boolean };

export type State = { session: SessionView | null; contract: ContractView | null };

const sessionKey = (issueKey: string) => `session:${issueKey}`;
const voteKey = (issueKey: string, seat: Seat) => `vote:${issueKey}:${seat}`;
const contractKey = (issueKey: string) => `contract:${issueKey}`;
const now = () => new Date().toISOString();

async function loadSession(kv: Kv, issueKey: string): Promise<SessionRecord> {
  const s = await kv.get<SessionRecord>(sessionKey(issueKey));
  if (!s) throw new Refusal("no-session", "No review session has been started for this issue.");
  return s;
}

async function loadVotes(kv: Kv, issueKey: string): Promise<Record<Seat, VoteRecord | undefined>> {
  const [product, engineering, qa] = await Promise.all(SEATS.map((seat) => kv.get<VoteRecord>(voteKey(issueKey, seat))));
  return { product, engineering, qa };
}

function submittedAnswers(votes: Record<Seat, VoteRecord | undefined>): Partial<Record<Seat, Record<string, string>>> {
  const out: Partial<Record<Seat, Record<string, string>>> = {};
  for (const seat of SEATS) if (votes[seat]?.answers) out[seat] = votes[seat]!.answers;
  return out;
}

/** Starts a session from a stored extraction. A new hash replaces the old session and its votes; the contract stays. */
export async function createSession(
  kv: Kv,
  p: { issueKey: string; accountId: string; mode: Mode; hash: string },
): Promise<State> {
  const ex = await kv.get<StoredExtraction>(`extraction:${p.hash}`);
  if (!ex) throw new Refusal("no-extraction", "This requirement has not been analyzed yet.");
  if (!ex.supported) throw new Refusal("unsupported", ex.reason);
  const old = await kv.get<SessionRecord>(sessionKey(p.issueKey));
  if (old && old.hash === p.hash) throw new Refusal("session-exists", "A review session for this text already exists.");
  if (old) await Promise.all(SEATS.map((seat) => kv.delete(voteKey(p.issueKey, seat))));
  const d = distinguish(ex.vocabulary, ex.interpretations);
  const session: SessionRecord = {
    hash: p.hash,
    status: "voting",
    mode: p.mode,
    startedBy: p.accountId,
    vocabulary: ex.vocabulary,
    interpretations: ex.interpretations,
    questions: d.questions,
    stats: { total: d.total, divergent: d.divergent, equivalent: d.equivalent },
    decisions: {},
  };
  await kv.set(sessionKey(p.issueKey), session);
  return readState(kv, p.issueKey, p.accountId);
}

/** Team: one account, one seat. Solo: only the starter, who may hold every seat. The write is create-only. */
export async function claimSeat(kv: Kv, issueKey: string, accountId: string, seat: Seat): Promise<State> {
  const s = await loadSession(kv, issueKey);
  if (s.status !== "voting") throw new Refusal("voting-closed", "Answers are already revealed.");
  if (s.mode === "solo" && accountId !== s.startedBy) {
    throw new Refusal("solo-starter-only", "This is a solo review: only the person who started it answers.");
  }
  const votes = await loadVotes(kv, issueKey);
  if (votes[seat]) {
    if (votes[seat]!.by === accountId) return readState(kv, issueKey, accountId);
    throw new Refusal("seat-taken", "Someone else has taken this seat.");
  }
  if (s.mode === "team" && SEATS.some((other) => votes[other]?.by === accountId)) {
    throw new Refusal("one-seat-per-account", "You already hold a seat. Release it first.");
  }
  if (!(await kv.create(voteKey(issueKey, seat), { by: accountId, at: now() } satisfies VoteRecord))) {
    throw new Refusal("seat-taken", "Someone else has just taken this seat.");
  }
  return readState(kv, issueKey, accountId);
}

/** Gives up a seat that has not been submitted. */
export async function releaseSeat(kv: Kv, issueKey: string, accountId: string, seat: Seat): Promise<State> {
  const s = await loadSession(kv, issueKey);
  const v = await kv.get<VoteRecord>(voteKey(issueKey, seat));
  if (!v || v.by !== accountId) throw new Refusal("not-your-seat", "You do not hold this seat.");
  if (v.answers || s.status !== "voting") throw new Refusal("already-submitted", "This seat's answers are already in.");
  await kv.delete(voteKey(issueKey, seat));
  return readState(kv, issueKey, accountId);
}

/** Every question must be answered with an outcome from the vocabulary. A submitted seat cannot change. */
export async function submitVotes(
  kv: Kv,
  issueKey: string,
  accountId: string,
  seat: Seat,
  answers: Record<string, string>,
): Promise<State> {
  const s = await loadSession(kv, issueKey);
  if (s.status !== "voting") throw new Refusal("voting-closed", "Answers are already revealed.");
  const v = await kv.get<VoteRecord>(voteKey(issueKey, seat));
  if (!v || v.by !== accountId) throw new Refusal("not-your-seat", "Claim this seat before answering.");
  if (v.answers) throw new Refusal("already-submitted", "This seat's answers are already in and cannot change.");
  const ids = new Set(s.questions.map((q) => q.id));
  const clean: Record<string, string> = {};
  for (const q of s.questions) {
    const a = answers?.[q.id];
    if (typeof a !== "string" || !s.vocabulary.outcomes.includes(a)) {
      throw new Refusal("bad-answers", `Question ${q.id} needs one of: ${s.vocabulary.outcomes.join(", ")}.`);
    }
    clean[q.id] = a;
  }
  if (Object.keys(answers).some((id) => !ids.has(id))) throw new Refusal("bad-answers", "Answers name an unknown question.");
  await kv.set(voteKey(issueKey, seat), { ...v, answers: clean, submittedAt: now() } satisfies VoteRecord);
  return readState(kv, issueKey, accountId);
}

/** D11: three seats in, anyone; two seats in, only the starter; fewer, nobody. */
export async function reveal(kv: Kv, issueKey: string, accountId: string): Promise<State> {
  const s = await loadSession(kv, issueKey);
  if (s.status !== "voting") return readState(kv, issueKey, accountId);
  const votes = await loadVotes(kv, issueKey);
  const n = SEATS.filter((seat) => votes[seat]?.answers).length;
  if (n < 2) throw new Refusal("reveal-too-early", "At least two seats must submit before answers are revealed.");
  if (n < 3 && accountId !== s.startedBy) {
    throw new Refusal("reveal-starter-only", "Only the person who started the session can reveal before all three seats are in.");
  }
  await kv.set(sessionKey(issueKey), { ...s, status: "revealed", revealedAt: now() } satisfies SessionRecord);
  return readState(kv, issueKey, accountId);
}

/** Records the agreed outcome for a question the seats disagreed on. Allowed only after reveal. */
export async function resolve(
  kv: Kv,
  issueKey: string,
  accountId: string,
  p: { questionId: string; outcome: string; note: string },
): Promise<State> {
  const s = await loadSession(kv, issueKey);
  if (s.status !== "revealed") throw new Refusal("not-revealed", "Disagreements can be resolved only after reveal, before approval.");
  if (!s.questions.some((q) => q.id === p.questionId)) throw new Refusal("unknown-question", "No such question.");
  if (!s.vocabulary.outcomes.includes(p.outcome)) {
    throw new Refusal("bad-outcome", `Pick one of: ${s.vocabulary.outcomes.join(", ")}.`);
  }
  const ag = agreement(s.questions, submittedAnswers(await loadVotes(kv, issueKey)));
  if (ag.perQuestion[p.questionId]) throw new Refusal("no-disagreement", "The seats already agree on this question.");
  const decisions = { ...s.decisions, [p.questionId]: { outcome: p.outcome, note: p.note, by: accountId, at: now() } };
  await kv.set(sessionKey(issueKey), { ...s, decisions } satisfies SessionRecord);
  return readState(kv, issueKey, accountId);
}

/** Stores `contract:{issueKey}` from buildContract once every question is agreed or resolved. */
export async function approveContract(kv: Kv, issueKey: string, accountId: string): Promise<State> {
  const s = await loadSession(kv, issueKey);
  if (s.status !== "revealed") throw new Refusal("not-revealed", "A contract can be approved only after reveal, once.");
  const given = submittedAnswers(await loadVotes(kv, issueKey));
  const ag = agreement(s.questions, given);
  const answers: Record<string, string> = {};
  const notes: Record<string, string> = {};
  const open: string[] = [];
  for (const q of s.questions) {
    const d = s.decisions[q.id];
    if (d) {
      answers[q.id] = d.outcome;
      notes[q.id] = d.note;
    } else if (ag.perQuestion[q.id]) {
      answers[q.id] = Object.values(given).find((a) => a?.[q.id])![q.id];
    } else open.push(q.id);
  }
  if (open.length) throw new Refusal("unresolved", `Resolve every disagreement first (open: ${open.join(", ")}).`);
  const record: ContractRecord = {
    contract: buildContract(s.vocabulary, s.questions, answers, notes),
    approvedAt: now(),
    approvedBy: accountId,
    sourceHash: s.hash,
  };
  await kv.set(contractKey(issueKey), record);
  await kv.set(sessionKey(issueKey), { ...s, status: "resolved" } satisfies SessionRecord);
  return readState(kv, issueKey, accountId);
}

/**
 * Everything the caller may see. Before reveal: other seats show only holder and whether submitted; the caller's
 * own submitted answers are returned in team mode only (solo hides them until reveal, D10). After reveal: all
 * answers, agreement and matches.
 */
export async function readState(kv: Kv, issueKey: string, accountId: string): Promise<State> {
  const [s, c, votes] = await Promise.all([
    kv.get<SessionRecord>(sessionKey(issueKey)),
    kv.get<ContractRecord>(contractKey(issueKey)),
    loadVotes(kv, issueKey),
  ]);
  const contract: ContractView | null = c ? { ...c, textChanged: !!s && s.hash !== c.sourceHash } : null;
  if (!s) return { session: null, contract };
  const open = s.status !== "voting";
  const seats = {} as Record<Seat, SeatView>;
  for (const seat of SEATS) {
    const v = votes[seat];
    const view: SeatView = { accountId: v?.by ?? null, submitted: !!v?.answers };
    if (v?.answers && (open || (s.mode === "team" && v.by === accountId))) view.answers = { ...v.answers };
    seats[seat] = view;
  }
  const session: SessionView = { ...s, decisions: { ...s.decisions }, seats };
  if (open) {
    const given = submittedAnswers(votes);
    session.agreement = agreement(s.questions, given);
    session.matches = {};
    for (const seat of SEATS) {
      const a = given[seat];
      if (a) session.matches[seat] = consistentWith(buildContract(s.vocabulary, s.questions, a), s.interpretations);
    }
  }
  return { session, contract };
}
