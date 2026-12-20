// Forge key-value storage behind the Kv seam. Never imported by tests.
// API: https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/
import { kvs } from "@forge/kvs";
import type { Kv } from "./kv";

export const forgeKv: Kv = {
  async get<T>(key: string) {
    return ((await kvs.get(key)) ?? undefined) as T | undefined;
  },
  async set(key, value) {
    await kvs.set(key, value as object);
  },
  // keyPolicy FAIL_IF_EXISTS: "if the key already exists, don't overwrite it". The docs do not say whether the
  // refused write throws or returns, nor the error shape, so both paths are checked by reading back (kvs.get is
  // strictly consistent). Values written through create carry a timestamp, so two racers' values differ.
  async create(key, value) {
    try {
      await kvs.set(key, value as object, { keyPolicy: "FAIL_IF_EXISTS" });
    } catch (err) {
      if ((await kvs.get(key)) === undefined) throw err;
      return false;
    }
    return canonical(await kvs.get(key)) === canonical(value);
  },
  async delete(key) {
    await kvs.delete(key);
  },
};

/** JSON with object keys sorted, so a read-back compares equal whatever key order storage returns. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );
}
