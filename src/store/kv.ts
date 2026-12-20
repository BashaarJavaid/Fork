// The one storage seam (DESIGN.md §6). The Forge implementation lives in forge-kv.ts so tests never load @forge/kvs.

export interface Kv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  /** Writes only if the key does not exist. Returns false, and writes nothing, if it does. */
  create(key: string, value: unknown): Promise<boolean>;
  delete(key: string): Promise<void>;
}

/** In-memory store for tests. Values go through JSON like Forge storage does. */
export function memoryKv(): Kv & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get<T>(key: string) {
      const raw = data.get(key);
      return raw === undefined ? undefined : (JSON.parse(raw) as T);
    },
    async set(key, value) {
      data.set(key, JSON.stringify(value));
    },
    // No await between the check and the write, so it is atomic, like keyPolicy FAIL_IF_EXISTS.
    async create(key, value) {
      if (data.has(key)) return false;
      data.set(key, JSON.stringify(value));
      return true;
    },
    async delete(key) {
      data.delete(key);
    },
  };
}
