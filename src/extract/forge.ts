// Forge wiring for the extraction job. Never imported by tests: job.ts and sources.ts take these as arguments.
// requestJira as the user: https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestjira/
// Queue and consumer:     https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/
import api, { route } from "@forge/api";
import { Queue } from "@forge/events";
import { callExtraction } from "../llm/client";
import { forgeKv } from "../store/forge-kv";
import { enqueueAnalysis as enqueue, runExtraction } from "./job";
import type { JobEvent, JobRecord } from "./job";
import type { FetchIssue } from "./sources";
import { isReplayEvent, replayConsumer } from "./replay-forge"; // T-24

const queue = new Queue({ key: "extraction-queue" });

/** Must be called from a resolver (user context): asUser() only works in UI Kit modules. Jira answers 404 for an issue the user cannot see. */
const fetchIssue: FetchIssue = async (key, fields) => {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`, {
    headers: { Accept: "application/json" },
  });
  return { status: res.status, body: res.ok ? await res.json() : undefined };
};

/** For T-20's `analyze` resolver: `enqueueAnalysis(context.extension.issue.key, context.accountId)`. */
export function enqueueAnalysis(issueKey: string, accountId: string): Promise<JobRecord> {
  return enqueue(
    { kv: forgeKv, fetchIssue, push: async (e) => void (await queue.push([{ body: e }])) },
    issueKey,
    accountId,
  );
}

/** The `extraction-consumer` handler. Never throws (see job.ts). */
export async function extractionConsumer(event: { body: JobEvent }): Promise<void> {
  if (isReplayEvent(event.body)) return replayConsumer(event.body); // T-24: replay events share this queue
  await runExtraction({ kv: forgeKv, call: callExtraction }, event.body);
}
