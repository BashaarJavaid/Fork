// T-24: the compare_behavior tool (DESIGN.md §8): which approved examples of one issue's contract change under a
// linked issue's requirement. Pure: takes a Kv and a Jira read, so compare_behavior.test.ts runs it on memoryKv().
// It returns the stored replay only, through viewFor (the panel's own read). It never starts a check and never calls
// the model: a check costs a model call, so a human runs it from the Fork panel.
// Both issues are read as the invoking user before anything is returned.
import { hashSources } from "../extract/sources";
import type { FetchIssue } from "../extract/sources";
import { pairSources, replayKey, textOf, viewFor } from "../extract/replay";
import type { ReplayRecord } from "../extract/replay";
import type { Kv } from "../store/kv";
import type { ContractRecord } from "../store/session";
import { CONSENT_HINT, parseIssueKey } from "./results";

export type CompareDeps = { kv: Kv; fetchIssue: FetchIssue; now?: Date; log?: (m: string) => void };

type Out = Record<string, unknown>;

/** The same error results as runTool (results.ts) for one issue's as-user read, or its text. */
async function readAsUser(deps: CompareDeps, key: string): Promise<{ text: string } | Out> {
  let r: Awaited<ReturnType<FetchIssue>>;
  try {
    r = await deps.fetchIssue(key, "summary,description");
  } catch {
    return { error: "consent-needed", issueKey: key, hint: CONSENT_HINT };
  }
  if (r.status === 401) return { error: "consent-needed", issueKey: key, hint: CONSENT_HINT };
  if (r.status === 404 || r.status === 403) {
    return { error: "no-access", issueKey: key, hint: `Issue ${key} does not exist, or you do not have permission to see it. Check the key; Fork shows only issues you can open in Jira.` };
  }
  if (r.status < 200 || r.status >= 300) return { error: "jira-unavailable", issueKey: key, hint: `Jira answered status ${r.status} when Fork read ${key}. Try again in a minute.` };
  return { text: textOf(r.body) };
}

export async function compareBehavior(deps: CompareDeps, rawKey: unknown, rawOther: unknown, accountId: string | undefined): Promise<string> {
  const log = deps.log ?? console.log;
  const out = (r: Out) => {
    log(JSON.stringify({ tool: "compare_behavior", issueKey: r.issueKey ?? null, result: "error" in r ? r.error : r.status }));
    return JSON.stringify(r);
  };
  const a = parseIssueKey(rawKey);
  const b = parseIssueKey(rawOther);
  for (const [k, raw] of [[a, rawKey], [b, rawOther]] as const) {
    if (!k) return out({ error: "bad-issue-key", hint: `"${String(raw ?? "").slice(0, 40)}" is not a Jira issue key. Pass keys like KAN-4: the project key, a dash, a number.` });
  }
  if (a === b) return out({ error: "same-issue", issueKey: a, hint: "Pass two different issues: the one with the approved contract and the one that may change it." });
  if (!accountId) return out({ error: "no-user", issueKey: a, hint: "Fork answers only for a signed-in Atlassian user. Sign in and try again." });

  // Both issues as the user, before anything stored is looked at.
  const ra = await readAsUser(deps, a!);
  if (!("text" in ra)) return out(ra);
  const rb = await readAsUser(deps, b!);
  if (!("text" in rb)) return out(rb);

  try {
    // issueKey is the contract's issue (DESIGN.md §8); accept the keys the other way round too.
    const [ca, cb, recA, recB] = await Promise.all([
      deps.kv.get<ContractRecord>(`contract:${a}`),
      deps.kv.get<ContractRecord>(`contract:${b}`),
      deps.kv.get<ReplayRecord>(replayKey(b!, a!)),
      deps.kv.get<ReplayRecord>(replayKey(a!, b!)),
    ]);
    // A check that exists wins; otherwise the side that has a contract.
    const swap = ca && recA ? false : cb && recB ? true : !ca && !!cb;
    const [contractKey, newKey, contract, texts] = swap ? [b!, a!, cb!, [ra.text, rb.text]] : [a!, b!, ca, [rb.text, ra.text]];
    const ids = { issueKey: contractKey, otherIssueKey: newKey };
    if (!contract) {
      return out({
        ...ids,
        status: "no-contract",
        message: `Neither ${a} nor ${b} has an approved behaviour contract, so there is nothing to compare. Ask the team to approve one in the Fork panel.`,
      });
    }
    const runIt = `Fork does not run the check from here. Ask a human to open ${newKey} in Jira, open the Fork panel and click "Check against the approved behaviour of ${contractKey}", then call compare_behavior again.`;
    const v = await viewFor(deps.kv, newKey, contractKey, contract, hashSources(pairSources(texts[0] as string, contractKey, texts[1] as string)), deps.now);
    if (v.status === "none") {
      return out({
        ...ids,
        status: "not-run",
        message: v.stale
          ? `${contractKey}'s contract was approved again after the last check of ${newKey}, so that check no longer applies. ${runIt}`
          : `No check has been run of ${newKey} against the approved behaviour of ${contractKey}. ${runIt}`,
      });
    }
    if (v.status === "running") return out({ ...ids, status: "running", message: `A check of ${newKey} against ${contractKey} is running now. Call compare_behavior again in a minute.` });
    if (v.status === "failed") return out({ ...ids, status: "failed", message: `The last check of ${newKey} against ${contractKey} failed: ${v.message} ${runIt}` });
    const staleNote = v.stale ? `WARNING: ${newKey} or ${contractKey} changed after this check, so it may be out of date; ask a human to run it again in the Fork panel. ` : "";
    if (v.status === "unsupported") {
      return out({
        ...ids,
        status: "unsupported",
        textChanged: v.stale,
        message: `${staleNote}${newKey} cannot be written in the terms of ${contractKey}'s approved contract, so Fork cannot say which approved examples it changes. Reason: ${v.message}`,
      });
    }
    const changed = v.changed ?? [];
    const unchanged = v.unchanged ?? [];
    return out({
      ...ids,
      status: "compared",
      textChanged: v.stale,
      checkedAt: v.startedAt,
      message:
        `${staleNote}Checked ${newKey} against the approved behaviour of ${contractKey}: ${changed.length} of ${v.total} approved examples change, ${unchanged.length} stay the same.` +
        (changed.length ? ` Each changed example gives its approved outcome ("was") and the outcome under ${newKey} ("now"). Confirm the changes with the team before implementing them.` : ""),
      total: v.total,
      changedCount: changed.length,
      unchangedCount: unchanged.length,
      changed,
      unchanged,
    });
  } catch (err) {
    log(JSON.stringify({ tool: "compare_behavior", failed: (err as Error)?.stack ?? String(err) }));
    return out({ error: "internal", issueKey: a, hint: "Fork could not read its stored data for these issues. Try again in a minute." });
  }
}
