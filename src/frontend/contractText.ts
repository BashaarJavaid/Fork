// Resolve and contract wording (DESIGN.md §11 screens 8 and 9). Pure: no React, no Forge, so contractText.test.ts
// checks it with memoryKv-built states.
import { consistentWith, describeScenario } from "../core/index";
import type { Example, Seat, Vocabulary } from "../core/index";
import type { PanelState } from "../resolvers/state";
import type { ContractView, SessionView } from "../store/session";
import { SEAT_NAMES, joinAnd } from "./revealText";

const SEATS: Seat[] = ["product", "engineering", "qa"];

/** Same as NOTE_MAX in src/resolvers/state.ts (a value import from there would bundle the samples into the panel); a test keeps them equal. */
export const NOTE_MAX = 500;

/** T-23 fills this in with the MCP endpoint line (e.g. the URL to connect to). Empty: no line is shown. */
export const MCP_ENDPOINT_HINT =
  "MCP endpoint: https://mcp.atlassian.com/forge/205f1b7b-4fb1-4664-a6a8-daeffbbed776. A site admin must first enable Fork's tools for external MCP clients (Atlassian Administration, Connected apps).";

export const AGENT_TOOLS = ["get_behavior_contract", "get_unresolved_examples", "get_approved_test_cases"];

export function agentHint(issueKey: string): string {
  return `A coding agent connected to Fork through the Atlassian MCP server can fetch this contract by issue key (${issueKey}) with ${joinAnd(AGENT_TOOLS)}.`;
}

/** Questions the seats disagreed on, in question order. Empty before reveal. */
export function disagreed(s: SessionView): string[] {
  return s.questions.filter((q) => s.agreement && !s.agreement.perQuestion[q.id]).map((q) => q.id);
}

/** Disagreed questions with no decision yet; Approve is offered only when this is empty. */
export function openQuestions(s: SessionView): string[] {
  return disagreed(s).filter((id) => !s.decisions[id]);
}

/** "Product: reject · Engineering: no answer · QA: approve" */
export function seatAnswersLine(s: SessionView, questionId: string): string {
  return SEATS.map((seat) => `${SEAT_NAMES[seat]}: ${s.seats[seat].answers?.[questionId] ?? "no answer"}`).join("  ·  ");
}

/** "Days since purchase 0, premium customer: yes, discounted purchase: yes → reject" */
export function exampleLine(v: Vocabulary, e: Example): string {
  return `${describeScenario(v, e.scenario)} → ${e.outcome}`;
}

/**
 * Which readings give the approved outcome on every example. The readings compared are the session's, and only when
 * that session was made from the same text as the contract; otherwise the contract predates the current readings.
 */
export function contractReadingsLine(contract: ContractView, session: SessionView | null): string {
  if (!session || session.hash !== contract.sourceHash) {
    return "This contract was approved against an earlier version of the text, so it is not compared with the current readings.";
  }
  const ids = consistentWith(contract.contract, session.interpretations);
  if (!ids.length) return "None of the proposed readings gives the approved outcome on every example.";
  return ids.length === 1
    ? `Reading ${ids[0]} gives the approved outcome on every example.`
    : `Readings ${joinAnd(ids)} give the approved outcome on every example.`;
}

/**
 * True once the requirement was analyzed again (or a new review started) from text that differs from what the
 * contract was approved against. The panel cannot know about an edit before someone clicks Analyze: getState does
 * not read the issue on every poll.
 */
export function textChangedSinceApproval(state: PanelState): boolean {
  const c = state.contract;
  if (!c) return false;
  return c.textChanged || (!!state.job?.hash && state.job.hash !== c.sourceHash);
}

/** "20 Dec 2026, 14:05" in the viewer's locale. */
export function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
