// The extraction job (DESIGN.md §3 steps 2–3, §6, §10).
//
// enqueueAnalysis runs in the `analyze` resolver, as the user: it reads the sources with the user's permissions,
// hashes them, and answers from a bundled sample or the storage cache when it can. Only on a miss does it write
// `job:{issueKey}` as queued and push the already-gathered sources to the queue. `asUser()` is "only available in
// modules that support the UI kit" (requestJira reference), so the consumer never calls Jira.
//
// runExtraction is the queue consumer's body. It never throws: async events are redelivered when a consumer fails
// and each redelivery would be a paid model call. It acts only if the job record still names this exact event.
// Async events: https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/
// LLM limits and the 429 codes: https://developer.atlassian.com/platform/forge/limits-llm/
import { distinguish, validateExtraction } from "../core/index";
import type { SourceText } from "../core/index";
import type { Message } from "@forge/llm";
import { SYSTEM_PROMPT, retryMessage, sourcesMessage } from "../llm/prompt";
import type { Kv } from "../store/kv";
import type { StoredExtraction } from "../store/session";
import { findSample } from "./samples";
import { gatherSources, SourceError } from "./sources";
import type { FetchIssue } from "./sources";

export const MODEL = "claude-sonnet-5-5";
/** A job still `running` after this long was killed by the consumer timeout (900 s); Analyze may start it again. */
const STALE_MS = 16 * 60 * 1000;

export const MESSAGES = {
  quota: "Fork's hourly analysis budget is used up. Try again after the hour, or create a sample below: samples need no analysis.",
  busy: "The model is busy right now. Try again in a minute.",
  invalid: "Fork could not get a usable answer from the model, even on a second try. Try again. If it keeps failing, Fork cannot model this requirement yet.",
  error: "Fork could not get an answer from the model. Try Analyze again.",
  queue: "Fork could not start the analysis. Try Analyze again.",
  empty: "This issue has no description, so there is nothing to analyze. Add the requirement to the description and analyze again.",
};

export type JobStatus = "queued" | "running" | "done" | "failed";
/** `job:{issueKey}`. §6 plus `warnings` (truncation), `from` (where the extraction came from) and `by` (who asked). */
export type JobRecord = {
  status: JobStatus;
  hash?: string;
  error?: string;
  startedAt: string;
  warnings?: string[];
  from?: "sample" | "cache" | "model";
  by?: string;
};

/** What is pushed to the queue. `startedAt` names the job, so a stale or redelivered event is recognised. */
export type JobEvent = { issueKey: string; hash: string; startedAt: string; sources: SourceText[] };

export type CallModel = (model: string, messages: Message[]) => Promise<{ args: unknown }>;

const jobKey = (issueKey: string) => `job:${issueKey}`;
const extractionKey = (hash: string) => `extraction:${hash}`;

export async function enqueueAnalysis(
  deps: { kv: Kv; fetchIssue: FetchIssue; push: (e: JobEvent) => Promise<void>; now?: () => Date; log?: (m: string) => void },
  issueKey: string,
  accountId: string,
): Promise<JobRecord> {
  const { kv } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const log = deps.log ?? console.log;
  const startedAt = now.toISOString();
  const save = async (job: JobRecord) => (await kv.set(jobKey(issueKey), job), job);

  let g;
  try {
    g = await gatherSources(deps.fetchIssue, issueKey);
  } catch (err) {
    log(`fork: reading ${issueKey} failed: ${(err as Error).message}${err instanceof SourceError ? ` (HTTP ${err.status})` : ""}`);
    return save({ status: "failed", error: err instanceof SourceError ? err.message : MESSAGES.queue, startedAt, by: accountId });
  }
  const base = { hash: g.hash, startedAt, by: accountId, ...(g.warnings.length ? { warnings: g.warnings } : {}) };

  const prev = await kv.get<JobRecord>(jobKey(issueKey));
  const inFlight = prev && prev.hash === g.hash && (prev.status === "queued" || prev.status === "running");
  if (inFlight && now.getTime() - Date.parse(prev.startedAt) < STALE_MS) return prev;

  const sample = findSample(g.hash);
  if (sample) {
    log(`fork: ${issueKey} matched bundled sample "${sample.id}"; no model call`);
    await kv.set(extractionKey(g.hash), sample.extraction);
    return save({ status: "done", from: "sample", ...base });
  }
  if (await kv.get<StoredExtraction>(extractionKey(g.hash))) {
    log(`fork: ${issueKey} cache hit ${g.hash.slice(0, 12)}; no model call`);
    return save({ status: "done", from: "cache", ...base });
  }
  if (g.empty) {
    // Nothing to read: the honest answer is "cannot model this", and it costs no model call.
    await kv.set(extractionKey(g.hash), { supported: false, reason: MESSAGES.empty, at: startedAt } satisfies StoredExtraction);
    return save({ status: "done", ...base });
  }

  const job = await save({ status: "queued", ...base });
  try {
    await deps.push({ issueKey, hash: g.hash, startedAt, sources: g.sources });
  } catch (err) {
    log(`fork: queue push for ${issueKey} failed: ${(err as Error).message}`);
    return save({ ...job, status: "failed", error: MESSAGES.queue });
  }
  return job;
}

export async function runExtraction(
  deps: { kv: Kv; call: CallModel; now?: () => Date; log?: (m: string) => void },
  e: JobEvent,
): Promise<void> {
  const { kv } = deps;
  const log = deps.log ?? console.log;
  const now = () => (deps.now ?? (() => new Date()))().toISOString();
  try {
    const job = await kv.get<JobRecord>(jobKey(e.issueKey));
    // Redelivered, superseded by a newer Analyze, or already finished: do nothing, pay nothing.
    if (!job || job.status !== "queued" || job.hash !== e.hash || job.startedAt !== e.startedAt) {
      log(`fork: ignoring event for ${e.issueKey} (job ${job?.status ?? "missing"})`);
      return;
    }
    // A newer Analyze may have replaced the job while the model was working: never write over it.
    const finish = async (patch: Partial<JobRecord>) => {
      const cur = await kv.get<JobRecord>(jobKey(e.issueKey));
      if (cur && cur.startedAt !== e.startedAt) return log(`fork: ${e.issueKey} superseded; result kept in cache only`);
      await kv.set(jobKey(e.issueKey), { ...job, ...patch });
    };
    await finish({ status: "running" });

    if (await kv.get<StoredExtraction>(extractionKey(e.hash))) {
      log(`fork: ${e.issueKey} cache hit ${e.hash.slice(0, 12)} in consumer; no model call`);
      await finish({ status: "done", from: "cache" });
      return;
    }

    const messages: Message[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: sourcesMessage(e.sources) },
    ];
    const usage: unknown[] = []; // per attempt, for the measured cost in HARDENING.md
    for (let attempt = 1; attempt <= 2; attempt++) {
      let args: unknown;
      try {
        const r = (await deps.call(MODEL, messages)) as { args: unknown; usage?: unknown };
        args = r.args;
        usage.push(r.usage ?? null);
      } catch (err) {
        const error = modelErrorMessage(err);
        log(`fork: model call for ${e.issueKey} failed: ${describe(err)}`);
        await finish({ status: "failed", error });
        return;
      }
      const v = validateExtraction(args, e.sources);
      if (v.ok) {
        await kv.set(extractionKey(e.hash), { ...v.value, model: MODEL, at: now() } satisfies StoredExtraction);
        const warnings = [...(job.warnings ?? []), ...v.warnings];
        await finish({ status: "done", from: "model", ...(warnings.length ? { warnings } : {}) });
        log(`fork: ${e.issueKey} done on attempt ${attempt} (${v.value.supported ? "supported" : "unsupported"})`);
        try {
          // Measurements only (T-30): never affects the result.
          const d = v.value.supported ? distinguish(v.value.vocabulary, v.value.interpretations) : null;
          const m = { key: e.issueKey, seconds: Math.round((Date.now() - Date.parse(e.startedAt)) / 100) / 10, attempts: attempt, supported: v.value.supported,
            readings: v.value.supported ? v.value.interpretations.length : 0, scenarios: d?.total ?? 0, divergent: d?.divergent ?? 0, questions: d?.questions.length ?? 0, usage };
          log(`fork-eval: ${JSON.stringify(m)}`);
        } catch { /* measurement only */ }
        return;
      }
      log(`fork: ${e.issueKey} attempt ${attempt} invalid: ${v.errors.slice(0, 5).join(" | ")}`);
      messages.push({ role: "user", content: retryMessage(args, v.errors) });
    }
    await finish({ status: "failed", error: MESSAGES.invalid });
  } catch (err) {
    // Storage failed. Swallow it: a throw would redeliver the event and pay for the model again.
    log(`fork: consumer error for ${e.issueKey}: ${describe(err)}`);
    try {
      await kv.set(jobKey(e.issueKey), { status: "failed", hash: e.hash, startedAt: e.startedAt, error: MESSAGES.error } satisfies JobRecord);
    } catch {
      /* nothing more to do */
    }
  }
}

/**
 * The quota error's exact shape was never observed (T-01). The SDK throws ForgeLlmAPIError with `status`, `code`,
 * `message`, `context` (node_modules/@forge/llm/out/errors.d.ts); limits-llm lists the codes, all HTTP 429.
 * So: the quota code anywhere in the error wins; another known 429 code is a rate limit; an unknown 429 is
 * treated as the quota, the likeliest 429 for this app.
 */
export function modelErrorMessage(err: unknown): string {
  const e = (err ?? {}) as { status?: unknown; message?: unknown };
  const all = describe(err);
  if (all.includes("FORGE_LLMS_USAGE_QUOTA_EXCEEDED")) return MESSAGES.quota;
  if (e.status === 429 || /\b429\b/.test(String(e.message))) {
    return /RATE_LIMIT_EXCEEDED|FORGE_LLMS_TOKEN_LIMIT_EXCEEDED/.test(all) ? MESSAGES.busy : MESSAGES.quota;
  }
  return MESSAGES.error;
}

function describe(err: unknown): string {
  if (!err || typeof err !== "object") return String(err);
  const e = err as { name?: unknown; message?: unknown; status?: unknown; code?: unknown; context?: unknown; traceId?: unknown };
  try {
    return JSON.stringify({ name: e.name, message: e.message, status: e.status, code: e.code, context: e.context, traceId: e.traceId });
  } catch {
    return String(e.message);
  }
}
