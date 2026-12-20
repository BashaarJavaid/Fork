// Forge wiring for the agent and MCP tools. Never imported by tests: results.ts takes the Kv and the Jira read.
// Action handlers get (payload, context); the invoking user is context.accountId, never an input:
//   https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/
// The issue is read as the user, so Jira decides who may see it (404/403 → error result). From external MCP
// clients asUser "can fail when invoked remotely" without the user's consent entry (known issue):
//   https://developer.atlassian.com/platform/forge/read-jira-issues-with-a-rovo-mcp-tool/
// There is deliberately no asApp() fallback: with asApp the app would have to make its own permission check.
import api, { route } from "@forge/api";
import { forgeKv } from "../store/forge-kv";
import { approvedTestCases, behaviorContract, runTool, unresolvedExamples } from "./results";
import type { ReadIssue, ToolResult } from "./results";
import type { PanelState } from "../resolvers/state";

const readIssue: ReadIssue = async (key) => {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary`, { headers: { Accept: "application/json" } });
  if (!res.ok) return { status: res.status };
  const body = (await res.json()) as { fields?: { summary?: string } };
  return { status: res.status, summary: body.fields?.summary };
};

type Payload = { issueKey?: unknown };
// Observed on the demo site (2026-12-20): for actions the invoking user is NOT at context.accountId.
// Forge passes non-resolver functions { principal: { accountId }, ... }; accept either place.
type Context = { accountId?: string; principal?: { accountId?: string } };

function tool(name: string, build: (st: PanelState) => ToolResult) {
  return async (payload: Payload, context: Context): Promise<string> => {
    try {
      const accountId = context?.accountId ?? context?.principal?.accountId;
      // Shape only (keys, no values), to confirm where identity arrives in chat and over MCP.
      if (!accountId) console.log(JSON.stringify({ tool: name, noAccountId: true, contextKeys: Object.keys(context ?? {}), payloadKeys: Object.keys(payload ?? {}) }));
      return await runTool({ kv: forgeKv, readIssue }, name, payload?.issueKey, accountId, build);
    } catch (err) {
      console.log(JSON.stringify({ tool: name, failed: (err as Error)?.stack ?? String(err) }));
      return JSON.stringify({ error: "internal", hint: "Fork failed unexpectedly. Try again in a minute." });
    }
  };
}

export const getBehaviorContract = tool("get_behavior_contract", behaviorContract);
export const getUnresolvedExamples = tool("get_unresolved_examples", unresolvedExamples);
export const getApprovedTestCases = tool("get_approved_test_cases", approvedTestCases);
