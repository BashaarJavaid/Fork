// One forced tool call to Forge LLMs. No temperature, no top_p: the Claude 5.5 models reject them.
// https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-reference/
import { chat } from "@forge/llm";
import type { Message, Usage } from "@forge/llm";
import { EMIT_EXTRACTION_TOOL } from "./schema";

export async function callExtraction(
  model: string,
  messages: Message[],
): Promise<{ args: unknown; usage: Usage | undefined; finishReason: string | undefined }> {
  const res = await chat({
    model,
    messages,
    max_completion_tokens: 8000,
    tools: [EMIT_EXTRACTION_TOOL],
    tool_choice: { type: "function", function: { name: "emit_extraction" } },
  });
  const choice = res.choices[0];
  const call = choice?.message.tool_calls?.find((c) => c.function.name === "emit_extraction");
  const raw = call?.function.arguments;
  // The type says object; parse defensively in case the platform passes the JSON string through.
  // An unparsable string is returned as is: the validator rejects it and the one retry runs (T-11).
  let args: unknown = raw;
  if (typeof raw === "string") {
    try {
      args = JSON.parse(raw);
    } catch {
      args = raw;
    }
  }
  return { args, usage: res.usage, finishReason: choice?.finish_reason };
}
