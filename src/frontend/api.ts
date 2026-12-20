// The one typed wrapper around invoke. https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/invoke/
import { invoke } from "@forge/bridge";
import type { Failure } from "../resolvers/state";

export function isFailure(r: unknown): r is Failure {
  return !!r && typeof r === "object" && "error" in r && "message" in r;
}

/**
 * Calls a resolver. Never throws: a transport error becomes a Failure like the resolvers' own.
 * invoke() returns InvokeResponse<T> = T | { body, metadata }; the wrapped form is used only when a metadata argument
 * is passed (node_modules/@forge/bridge/out/invoke/invoke.js), and we never pass one, so the result is the body.
 */
export async function call<T>(key: string, payload?: Record<string, unknown>): Promise<T | Failure> {
  try {
    return (await invoke<T | Failure>(key, payload)) as T | Failure;
  } catch (err) {
    console.error(`fork: ${key} failed`, err);
    return { error: "network", message: "Fork could not reach its backend. Reload the page and try again." };
  }
}
