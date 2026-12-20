// Forge wiring for compare_behavior (T-24). Never imported by tests. Same identity rule as tools/forge.ts: the invoking
// user is context.accountId or context.principal.accountId (observed 2026-12-20), never an input.
//   https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/
// Both issues are read as the user; no asApp() fallback.
import api, { route } from "@forge/api";
import type { FetchIssue } from "../extract/sources";
import { forgeKv } from "../store/forge-kv";
import { compareBehavior as compare } from "./compare_behavior";

const fetchIssue: FetchIssue = async (key, fields) => {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`, { headers: { Accept: "application/json" } });
  return { status: res.status, body: res.ok ? await res.json() : undefined };
};

type Payload = { issueKey?: unknown; otherIssueKey?: unknown };
type Context = { accountId?: string; principal?: { accountId?: string } };

export async function compareBehavior(payload: Payload, context: Context): Promise<string> {
  try {
    const accountId = context?.accountId ?? context?.principal?.accountId;
    return await compare({ kv: forgeKv, fetchIssue }, payload?.issueKey, payload?.otherIssueKey, accountId);
  } catch (err) {
    console.log(JSON.stringify({ tool: "compare_behavior", failed: (err as Error)?.stack ?? String(err) }));
    return JSON.stringify({ error: "internal", hint: "Fork failed unexpectedly. Try again in a minute." });
  }
}
