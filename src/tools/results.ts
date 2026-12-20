// The agent and MCP tools (DESIGN.md §8): get_behavior_contract, get_unresolved_examples, get_approved_test_cases.
// Pure: takes a Kv and a Jira-read function, so tools.test.ts runs it on memoryKv(). The Forge wiring is forge.ts.
// Everything is read through buildState, the panel's own read, so secrecy stays in readState (src/store/session.ts).
// Before reveal no result carries any seat's answers; after reveal only the settled outcome per question.
// Results are read by a model: plain words in `message`, short field names, raw values next to the plain words.
// Size: the action module handles data "up to 5 MB" (rovo-action reference); these results are a few kilobytes.
import { describeScenario, distinguish } from "../core/index";
import type { Question, Scenario, Vocabulary } from "../core/index";
import { textChangedSinceApproval } from "../frontend/contractText";
import { buildState, contractGherkin } from "../resolvers/state";
import type { PanelState } from "../resolvers/state";
import type { Kv } from "../store/kv";

export type ToolError = { error: string; hint: string; issueKey?: string };
export type ToolResult = Record<string, unknown>;

/** What reading the issue as the invoking user gave. A throw (not a status) is the remote-consent known issue. */
export type ReadIssue = (issueKey: string) => Promise<{ status: number; summary?: string }>;

export type ToolDeps = { kv: Kv; readIssue: ReadIssue; now?: Date; log?: (m: string) => void };

export const KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;

export const CONSENT_HINT =
  "Fork could not read Jira as you. Open any Jira issue on this site, open the Fork panel once and click Allow access " +
  "(then Accept), and try again. If it still fails, check that Fork is listed under Connected apps at " +
  "https://id.atlassian.com/manage-profile/apps.";

const EDIT_NOTE = "A change to the ticket text is detected only after someone analyzes the issue again in the Fork panel.";
const ASK = "Do not guess or pick a reading: ask the team (product, engineering, QA) to settle it in the Fork panel on the issue.";

/** Trimmed, uppercased, shape-checked. Null when it is not an issue key. */
export function parseIssueKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toUpperCase();
  return KEY_RE.test(key) ? key : null;
}

/** Wraps one tool: key check, the as-user access check, then the builder. Always a JSON string, never a throw. */
export async function runTool(
  deps: ToolDeps,
  name: string,
  rawKey: unknown,
  accountId: string | undefined,
  build: (state: PanelState) => ToolResult,
): Promise<string> {
  const log = deps.log ?? console.log;
  const out = (r: ToolResult | ToolError) => {
    log(JSON.stringify({ tool: name, issueKey: r.issueKey ?? null, result: "error" in r ? r.error : r.status }));
    return JSON.stringify(r);
  };
  const issueKey = parseIssueKey(rawKey);
  if (!issueKey) {
    return out({ error: "bad-issue-key", hint: `"${String(rawKey ?? "").slice(0, 40)}" is not a Jira issue key. Pass a key like KAN-4: the project key, a dash, a number.` });
  }
  if (!accountId) return out({ error: "no-user", issueKey, hint: "Fork answers only for a signed-in Atlassian user. Sign in and try again." });

  let read: Awaited<ReturnType<ReadIssue>>;
  try {
    read = await deps.readIssue(issueKey);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    log(JSON.stringify({ tool: name, issueKey, asUserThrew: e?.name ?? "Error", message: e?.message ?? String(err) }));
    return out({ error: "consent-needed", issueKey, hint: CONSENT_HINT });
  }
  if (read.status === 401) return out({ error: "consent-needed", issueKey, hint: CONSENT_HINT });
  if (read.status === 404 || read.status === 403) {
    return out({
      error: "no-access",
      issueKey,
      hint: `Issue ${issueKey} does not exist, or you do not have permission to see it. Check the key; Fork shows only issues you can open in Jira.`,
    });
  }
  if (read.status < 200 || read.status >= 300) {
    return out({ error: "jira-unavailable", issueKey, hint: `Jira answered status ${read.status} when Fork read ${issueKey}. Try again in a minute.` });
  }

  try {
    const state = await buildState(deps.kv, issueKey, accountId, deps.now);
    return out({ issueKey, ...(read.summary ? { summary: read.summary } : {}), ...build(state) });
  } catch (err) {
    log(JSON.stringify({ tool: name, issueKey, failed: (err as Error)?.stack ?? String(err) }));
    return out({ error: "internal", issueKey, hint: "Fork could not read its stored data for this issue. Try again in a minute." });
  }
}

// Shared pieces

function scenarioView(v: Vocabulary, s: Scenario) {
  return { text: describeScenario(v, s), values: s };
}

function inputsView(v: Vocabulary) {
  return v.inputs.map((i) =>
    i.kind === "enum" ? { name: i.name, label: i.label, type: "enum", values: i.values }
    : i.kind === "int" ? { name: i.name, label: i.label, type: "int", min: i.min, max: i.max }
    : { name: i.name, label: i.label, type: "bool" },
  );
}

/** One question with each reading's outcome (interpretation id → outcome). Never anyone's answers. */
function questionView(v: Vocabulary, q: Question) {
  return { id: q.id, ...scenarioView(v, q.scenario), readings: q.outcomes };
}

/** Where the issue stands when there is no contract: a status word and one plain sentence. */
function noContract(st: PanelState): { status: string; message: string } {
  const k = st.issueKey;
  const s = st.session;
  if (s?.status === "voting") {
    return { status: "review-open", message: `No approved behaviour contract for ${k} yet. A review is in progress; the team's answers stay hidden until they are revealed. ${ASK}` };
  }
  if (s?.status === "revealed") {
    return { status: "review-revealed", message: `No approved behaviour contract for ${k} yet. The team's answers are revealed but not every question is settled and approved. ${ASK}` };
  }
  const job = st.job;
  if (!job) return { status: "not-analyzed", message: `No behaviour contract for ${k}. Nobody has analyzed this issue in Fork. ${ASK}` };
  if (job.status === "queued" || job.status === "running") {
    return { status: "analyzing", message: `No behaviour contract for ${k}. Fork is analyzing the issue right now. ${ASK}` };
  }
  if (job.status === "failed") return { status: "analysis-failed", message: `No behaviour contract for ${k}. The last analysis failed. ${ASK}` };
  if (st.analysis && !st.analysis.supported) {
    return { status: "unsupported", message: `No behaviour contract for ${k}. Fork cannot model this issue: ${st.analysis.reason}` };
  }
  return { status: "analyzed", message: `No behaviour contract for ${k}. The issue is analyzed but no review has started. ${ASK}` };
}

// The three tools

/** get_behavior_contract */
export function behaviorContract(st: PanelState): ToolResult {
  const c = st.contract;
  if (!c) return { ...noContract(st), review: st.session?.status ?? "none", next: "Call get_unresolved_examples to see the questions where the readings differ." };
  const v = c.contract.vocabulary;
  const changed = textChangedSinceApproval(st);
  const n = c.contract.examples.length;
  const reviewing = st.session && st.session.status !== "resolved" ? ` A new review of the issue is in progress (${st.session.status}).` : "";
  return {
    status: "approved",
    message:
      (changed ? `WARNING: the ticket text changed after this contract was approved, so it may be out of date; confirm with the team before relying on it. ` : "") +
      `Approved behaviour contract for ${st.issueKey}: ${n} example${n === 1 ? "" : "s"} the team agreed on or resolved. ` +
      `Implement so that each example gives its outcome, and quote the matching example when you explain behaviour. ` +
      `A case no example covers is not settled by this contract: ask a human.${reviewing}`,
    approvedAt: c.approvedAt,
    textChanged: changed,
    textNote: EDIT_NOTE,
    inputs: inputsView(v),
    outcomes: v.outcomes,
    examples: c.contract.examples.map((e, i) => ({
      n: i + 1,
      ...scenarioView(v, e.scenario),
      outcome: e.outcome,
      how: e.source,
      ...(e.note ? { note: e.note } : {}),
    })),
  };
}

/** get_unresolved_examples */
export function unresolvedExamples(st: PanelState): ToolResult {
  const s = st.session;
  const hasContract = !!st.contract;
  if (!s) {
    const base = noContract(st);
    if (base.status !== "analyzed" || !st.analysis?.supported) return { ...base, review: "none", hasContract, open: [] };
    const { vocabulary: v, interpretations } = st.analysis;
    const open = distinguish(v, interpretations).questions.map((q) => questionView(v, q));
    return {
      status: "analyzed",
      review: "none",
      hasContract,
      message: `${st.issueKey} is analyzed but no review has started, so all ${open.length} questions are open. Each shows what every reading of the ticket gives. ${ASK}`,
      outcomes: v.outcomes,
      readings: interpretations.map((i) => ({ id: i.id, title: i.title, summary: i.summary })),
      open,
    };
  }

  const v = s.vocabulary;
  const settledOutcome = (id: string): { outcome: string; how: "agreed" | "resolved"; note?: string } | null => {
    const d = s.decisions[id];
    if (d) return { outcome: d.outcome, how: "resolved", ...(d.note ? { note: d.note } : {}) };
    if (s.status === "voting" || !s.agreement?.perQuestion[id]) return null;
    // Agreed after reveal: every submitted seat gave the same outcome, so any submitted seat's answer is it.
    const seat = Object.values(s.seats).find((x) => x.answers?.[id]);
    return seat ? { outcome: seat.answers![id], how: "agreed" } : null;
  };
  const open = s.questions.filter((q) => !settledOutcome(q.id)).map((q) => questionView(v, q));
  const settled = s.status === "voting" ? [] : s.questions.flatMap((q) => {
    const o = settledOutcome(q.id);
    return o ? [{ id: q.id, ...scenarioView(v, q.scenario), ...o }] : [];
  });
  const total = s.questions.length;
  const message =
    s.status === "voting"
      ? `A review of ${st.issueKey} is in progress. These ${total} questions are where the readings of the ticket give different outcomes; the team's answers stay hidden until they are revealed. ${ASK}`
      : s.status === "revealed"
        ? `The team's answers for ${st.issueKey} are revealed: ${settled.length} of ${total} questions settled, ${open.length} open, and no contract is approved from this review yet. ${open.length ? ASK : "Ask the team to approve the contract in the Fork panel."}`
        : `Every question for ${st.issueKey} is settled and the contract is approved. Call get_behavior_contract for the agreed behaviour.`;
  const reanalyzed = st.job?.hash && st.job.hash !== s.hash
    ? { note: "The ticket was analyzed again after this review started; these questions come from the earlier text." }
    : {};
  return {
    status: s.status === "voting" ? "review-open" : s.status === "revealed" ? "review-revealed" : "resolved",
    review: s.status,
    hasContract,
    message,
    ...reanalyzed,
    outcomes: v.outcomes,
    readings: s.interpretations.map((i) => ({ id: i.id, title: i.title, summary: i.summary })),
    open,
    ...(s.status === "voting" ? {} : { settled }),
  };
}

/** get_approved_test_cases. `gherkin` is exactly the panel's export (contractGherkin). */
export function approvedTestCases(st: PanelState): ToolResult {
  const c = st.contract;
  if (!c) return { ...noContract(st), review: st.session?.status ?? "none", next: "Call get_unresolved_examples to see the questions where the readings differ." };
  const changed = textChangedSinceApproval(st);
  return {
    status: "approved",
    message:
      (changed ? "WARNING: the ticket text changed after this contract was approved, so these tests may be out of date. " : "") +
      `The approved behaviour contract for ${st.issueKey} as Gherkin, one scenario per example. Use them as acceptance tests.`,
    approvedAt: c.approvedAt,
    textChanged: changed,
    textNote: EDIT_NOTE,
    gherkin: contractGherkin(c, st.issueKey),
  };
}
