// SMOKE ONLY (T-02). The `ping_issue` action, used by the Rovo agent and the rovo:mcp module. Replaced in T-23.
// Reads the issue as the invoking user (asUser), so a user who cannot see the issue gets an error result.
// Also returns the smoke:ping value the issue panel writes, to show both run in the same installation.
// Docs: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/
//       https://developer.atlassian.com/platform/forge/read-jira-issues-with-a-rovo-mcp-tool/
import api, { route } from "@forge/api";
import { kvs } from "@forge/kvs";

type PingPayload = { issueKey?: string; context?: unknown };
type PingContext = { accountId?: string };

export async function pingIssue(payload: PingPayload, context: PingContext) {
  const issueKey = String(payload?.issueKey ?? "").trim().toUpperCase();
  // Logged so the smoke records which user and which product context the call came with (chat vs MCP).
  console.log(JSON.stringify({ smoke: "ping_issue", issueKey, accountId: context?.accountId ?? null, payloadContext: payload?.context ?? null }));
  const storageValue = (await kvs.get("smoke:ping")) ?? null;
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) {
    return JSON.stringify({ ok: false, error: `Not an issue key: "${issueKey}"`, storageValue });
  }
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
    if (!res.ok) {
      return JSON.stringify({ ok: false, issueKey, error: `Could not read issue ${issueKey} (status ${res.status})`, storageValue });
    }
    const issue = (await res.json()) as { fields?: { summary?: string } };
    return JSON.stringify({ ok: true, issueKey, summary: issue.fields?.summary ?? null, storageValue });
  } catch (e) {
    // asUser() throws when the user has not granted the app consent (known issue for external clients).
    const err = e as { name?: string; message?: string };
    console.log(JSON.stringify({ smoke: "ping_issue asUser threw", name: err?.name, message: err?.message }));
    return JSON.stringify({ ok: false, issueKey, error: `Could not read issue as you: ${err?.name ?? "Error"}: ${err?.message ?? ""}`, storageValue });
  }
}
