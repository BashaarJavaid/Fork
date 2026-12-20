// SMOKE ONLY (T-01). Remove before production (T-11): the web trigger, the queue consumer and their manifest entries.
//
// Web trigger: POST {op:"run", runId, model, text} queues one extraction; POST {op:"get", runId} returns its record.
// It refuses any call without the x-smoke-key header matching the encrypted SMOKE_KEY variable, so a stranger
// with the URL cannot spend the LLM budget. It only ever runs the extraction on the text it is given.
// Docs: https://developer.atlassian.com/platform/forge/events-reference/web-trigger/
//       https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/
import { Queue } from "@forge/events";
import { kvs } from "@forge/kvs";
import type { Message } from "@forge/llm";
import { distinguish, validateExtraction } from "../core/index";
import type { SourceText } from "../core/index";
import { callExtraction } from "../llm/client";
import { SYSTEM_PROMPT, retryMessage, userMessage } from "../llm/prompt";

const queue = new Queue({ key: "smoke-extraction-queue" });
const MODELS = ["claude-sonnet-5-5", "claude-haiku-5-5"];

type WebEvent = { body?: string; headers?: Record<string, string[]> };
const reply = (statusCode: number, data: unknown) => ({
  statusCode,
  headers: { "Content-Type": ["application/json"] },
  body: JSON.stringify(data),
});

export async function smokeTrigger(event: WebEvent) {
  const key = Object.entries(event.headers ?? {}).find(([k]) => k.toLowerCase() === "x-smoke-key")?.[1]?.[0];
  if (!process.env.SMOKE_KEY || key !== process.env.SMOKE_KEY) return reply(403, { error: "forbidden" });
  let req: { op?: string; runId?: string; model?: string; text?: string };
  try {
    req = JSON.parse(event.body ?? "{}");
  } catch {
    return reply(400, { error: "bad json" });
  }
  if (typeof req.runId !== "string" || !/^[\w-]{1,80}$/.test(req.runId)) return reply(400, { error: "bad runId" });
  if (req.op === "get") return reply(200, (await kvs.get(`smoke:${req.runId}`)) ?? null);
  if (req.op !== "run") return reply(400, { error: "bad op" });
  if (!MODELS.includes(req.model ?? "") || typeof req.text !== "string" || req.text.length > 12000) {
    return reply(400, { error: "bad model or text" });
  }
  await kvs.set(`smoke:${req.runId}`, { status: "queued" });
  await queue.push([{ body: { runId: req.runId, model: req.model, text: req.text } }]);
  return reply(202, { queued: req.runId });
}

type Attempt = { raw: unknown; usage: unknown; finishReason?: string; ms: number; errors?: string[]; warnings?: string[]; error?: unknown };

export async function smokeConsumer(event: { body: { runId: string; model: string; text: string } }) {
  const { runId, model, text } = event.body;
  const key = `smoke:${runId}`;
  // Never pay twice: a redelivered event finds the record already started and stops.
  const prior = (await kvs.get(key)) as { status?: string } | undefined;
  if (prior?.status && prior.status !== "queued") return;
  await kvs.set(key, { status: "running", model, startedAt: new Date().toISOString() });

  const sources: SourceText[] = [{ kind: "issue", text }];
  const messages: Message[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userMessage(text) },
  ];
  const attempts: Attempt[] = [];
  let result: Record<string, unknown> = {};
  try {
    for (let n = 0; n < 2; n++) {
      const t0 = Date.now();
      const { args, usage, finishReason } = await callExtraction(model, messages);
      const ms = Date.now() - t0;
      const v = validateExtraction(args, sources);
      attempts.push({ raw: args, usage, finishReason, ms, ...(v.ok ? { warnings: v.warnings } : { errors: v.errors }) });
      if (v.ok) {
        const x = v.value;
        if (x.supported) {
          const d = distinguish(x.vocabulary, x.interpretations);
          const k = x.interpretations.length;
          result = {
            valid: true, supported: true, interpretations: k, pairs: (k * (k - 1)) / 2,
            separatedPairs: (k * (k - 1)) / 2 - d.equivalent.length,
            total: d.total, divergent: d.divergent, questions: d.questions.length, equivalent: d.equivalent, value: x,
          };
        } else result = { valid: true, supported: false, reason: x.reason, value: x };
        break;
      }
      messages.push({ role: "user", content: retryMessage(args, v.errors) });
      result = { valid: false };
    }
  } catch (err) {
    const e = err as { message?: string; status?: number; code?: string; context?: unknown; traceId?: string };
    attempts.push({ raw: null, usage: null, ms: 0, error: { message: e.message, status: e.status, code: e.code, context: e.context, traceId: e.traceId } });
    result = { valid: false, error: true };
  }
  // Values must stay under the KVS per-value limit; raw outputs are a few KB each.
  await kvs.set(key, { status: "done", model, finishedAt: new Date().toISOString(), attempts, ...result });
}
