// Forge wiring for replay (T-24). Never imported by tests: replay.ts takes these as arguments.
// requestJira as the user: https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestjira/
// Queue (the existing extraction-queue; events carry kind "replay"): https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/
// Forge LLMs chat, forced tool call: https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-reference/
import api, { route } from "@forge/api";
import { Queue } from "@forge/events";
import { chat } from "@forge/llm";
import { forgeKv } from "../store/forge-kv";
import { EMIT_REPLAY_TOOL, isReplayEvent, replayViews, runReplay, startReplay } from "./replay";
import type { ReplayEvent, ReplayRecord, ReplayView } from "./replay";
import type { CallModel } from "./job";
import type { FetchIssue } from "./sources";

export { isReplayEvent };

const queue = new Queue({ key: "extraction-queue" });

/** As the user: Jira answers 404 for an issue the user cannot see. Resolver context only (asUser needs UI Kit). */
export const fetchIssueAsUser: FetchIssue = async (key, fields) => {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`, { headers: { Accept: "application/json" } });
  return { status: res.status, body: res.ok ? await res.json() : undefined };
};

/** Same call shape as src/llm/client.ts, forced to emit_replay. No temperature or top_p: the Claude 5.5 models reject them. */
const callReplay: CallModel = async (model, messages) => {
  const res = await chat({
    model,
    messages,
    max_completion_tokens: 4000,
    tools: [EMIT_REPLAY_TOOL],
    tool_choice: { type: "function", function: { name: "emit_replay" } },
  });
  const raw = res.choices[0]?.message.tool_calls?.find((c) => c.function.name === "emit_replay")?.function.arguments;
  if (typeof raw !== "string") return { args: raw };
  try {
    return { args: JSON.parse(raw) };
  } catch {
    return { args: raw }; // the validator rejects it and the one retry runs
  }
};

export function startReplayCheck(issueKey: string, otherKey: unknown, accountId: string): Promise<ReplayRecord> {
  return startReplay({ kv: forgeKv, fetchIssue: fetchIssueAsUser, push: async (e) => void (await queue.push([{ body: e }])) }, issueKey, otherKey, accountId);
}

export function getReplayViews(issueKey: string): Promise<ReplayView[]> {
  return replayViews({ kv: forgeKv, fetchIssue: fetchIssueAsUser }, issueKey);
}

/** Called by the extraction consumer for kind "replay" events. Never throws (see replay.ts). */
export async function replayConsumer(e: ReplayEvent): Promise<void> {
  await runReplay({ kv: forgeKv, call: callReplay }, e);
}
