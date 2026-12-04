// Shared rate-limit counters and the session denylist. Vercel runs many instances, so there the state must live in
// one Upstash Redis store (the REST API that Vercel's KV / Upstash integration provides); a single process elsewhere
// may keep it in memory. Imports nothing from the app, so Node can run it directly in tests.
type Fetch = typeof fetch;
export type Limited = { ok: true } | { ok: false; retryAfterSec: number };
export type Store = {
  /** Counts one request against `key`; refuses once more than `limit` arrived in the current fixed window. */
  hit(key: string, limit: number, windowSec: number): Promise<Limited>;
  revoke(id: string, ttlSec: number): Promise<void>;
  revoked(id: string): Promise<boolean>;
};

export function redisStore(url: string, token: string, f: Fetch = fetch): Store {
  const run = async (...cmds: (string | number)[][]): Promise<unknown[]> => {
    const r = await f(`${url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(cmds),
      signal: AbortSignal.timeout(5_000),
    });
    const j = r.ok ? await r.json().catch(() => undefined) : undefined;
    if (!Array.isArray(j) || j.length !== cmds.length || j.some((x) => !x || x.error)) throw new Error(`rate-limit store failed (${r.status})`);
    return j.map((x) => x.result);
  };
  return {
    async hit(key, limit, windowSec) {
      const k = `mopsy:rl:${key}`;
      const [n, , ttl] = await run(["INCR", k], ["EXPIRE", k, windowSec, "NX"], ["TTL", k]);
      return Number(n) <= limit ? { ok: true } : { ok: false, retryAfterSec: Math.max(1, Number(ttl)) };
    },
    async revoke(id, ttlSec) {
      await run(["SET", `mopsy:revoked:${id}`, "1", "EX", Math.max(1, Math.ceil(ttlSec))]);
    },
    async revoked(id) {
      const [n] = await run(["EXISTS", `mopsy:revoked:${id}`]);
      return Number(n) === 1;
    },
  };
}

export function memoryStore(clock = () => Date.now()): Store {
  const hits = new Map<string, { n: number; until: number }>();
  const gone = new Map<string, number>();
  const sweep = (t: number) => {
    if (hits.size + gone.size < 10_000) return;
    for (const [k, v] of hits) if (v.until <= t) hits.delete(k);
    for (const [k, u] of gone) if (u <= t) gone.delete(k);
  };
  return {
    async hit(key, limit, windowSec) {
      const t = clock();
      sweep(t);
      let h = hits.get(key);
      if (!h || h.until <= t) hits.set(key, (h = { n: 0, until: t + windowSec * 1000 }));
      h.n++;
      return h.n <= limit ? { ok: true } : { ok: false, retryAfterSec: Math.max(1, Math.ceil((h.until - t) / 1000)) };
    },
    async revoke(id, ttlSec) {
      gone.set(id, clock() + ttlSec * 1000);
    },
    async revoked(id) {
      return (gone.get(id) ?? 0) > clock();
    },
  };
}

/** A value as pasted: surrounding whitespace and one pair of matching quotes (Upstash's ".env" copy adds them) dropped. */
export const cleanEnvValue = (v: string | undefined) => v?.trim().replace(/^(["'])(.*)\1$/, "$2").trim() || undefined;

/**
 * Why a store call failed, safe to log: the HTTP status or the error's type and message, with URLs, quoted text and
 * anything token-like removed (some fetch errors quote the header or URL they rejected).
 */
export function storeErrorReason(e: unknown): string {
  if (!(e instanceof Error)) return "unknown error";
  const msg = e.message
    .replace(/(["'`]).*?\1/g, "<value>")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "<value>");
  const cause = e.cause instanceof Error ? ` (cause: ${e.cause.name})` : "";
  return `${e.name}: ${msg}${cause}`.slice(0, 200);
}

/** Redis when configured; memory off Vercel; on Vercel without Redis, none (the social routes then stay closed). */
export function storeFromEnv(env: Record<string, string | undefined> = process.env, f: Fetch = fetch): Store | undefined {
  const url = cleanEnvValue(env.UPSTASH_REDIS_REST_URL) || cleanEnvValue(env.KV_REST_API_URL);
  const token = cleanEnvValue(env.UPSTASH_REDIS_REST_TOKEN) || cleanEnvValue(env.KV_REST_API_TOKEN);
  if (url && token) return redisStore(url, token, f);
  return env.VERCEL ? undefined : memoryStore();
}
