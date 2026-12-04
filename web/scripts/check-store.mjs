// Live round trip against the shared store (Upstash Redis REST, or Vercel KV's): the rate-limit counter and the
// sign-out denylist the social routes use. Prints only pass/fail and the store's host, never the token.
// Run: node --env-file=<your local env file> scripts/check-store.mjs   (or: npm run check:store with the vars set)
import { randomBytes } from "node:crypto";
import { redisStore } from "../src/lib/server/store.ts";

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
if (!url || !token) {
  console.error("Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL and KV_REST_API_TOKEN).");
  process.exit(1);
}
const host = new URL(url).host;
const store = redisStore(url, token);
const id = `selftest:${randomBytes(8).toString("hex")}`; // expires within a minute
const fail = (why) => {
  console.error(`shared store check FAILED at ${host}: ${why}`);
  process.exit(1);
};
try {
  const hits = [await store.hit(id, 2, 60), await store.hit(id, 2, 60), await store.hit(id, 2, 60)];
  if (!hits[0].ok || !hits[1].ok) fail("the first two requests in a window were refused");
  if (hits[2].ok || !(hits[2].retryAfterSec > 0 && hits[2].retryAfterSec <= 60)) fail("the third request in a window of 2 was not refused");
  if (await store.revoked(id)) fail("a fresh session id reads as signed out");
  await store.revoke(id, 60);
  if (!(await store.revoked(id))) fail("a signed-out session id does not read as signed out");
} catch (e) {
  fail(e instanceof Error ? e.message : "unreachable");
}
console.log(`shared store OK at ${host}: rate limits and the sign-out denylist work (test keys expire in 60 s).`);
