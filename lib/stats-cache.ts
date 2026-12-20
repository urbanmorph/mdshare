// GET /api/stats is public and the same for everyone, and the home page, /new and /agent-rooms ask for
// it on every visit. One database read serves every visitor at a Cloudflare location for a minute:
// the answer is kept in the Workers Cache API (caches.default), which is per data center and works
// on a custom domain such as mdshare.live, not on *.workers.dev (staging), where put and match do
// nothing and every request reads the database, as before.
// https://developers.cloudflare.com/workers/runtime-apis/cache/

/** Seconds a browser and the edge keep the answer. */
export const STATS_MAX_AGE = 60;

/** The part of caches.default this uses. */
export type EdgeCache = {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, response: Response): Promise<void>;
};

/** caches.default on the Workers runtime (the site's types know only the browser's CacheStorage); undefined elsewhere. */
export const edgeCache = (): EdgeCache | undefined => (globalThis as { caches?: { default?: EdgeCache } }).caches?.default;

const warn = (what: string) => (err: unknown) => {
  console.warn(`stats: cache ${what} failed`, err instanceof Error ? err.message : String(err));
  return undefined;
};

/**
 * The /api/stats answer. Only GET uses the cache. The key is the bare URL, without the query string
 * or the caller's headers, so neither makes a second entry or gets past it. A failed read is
 * answered as Astro answered it before (500, no body), marked no-store, and never kept.
 */
export async function statsResponse(request: Request, read: () => Promise<unknown>, cache: EdgeCache | undefined): Promise<Response> {
  const key = cache && request.method === "GET" ? new Request(new URL("/api/stats", request.url)) : undefined;
  if (cache && key) {
    const hit = await cache.match(key).catch(warn("match"));
    if (hit) return hit;
  }
  let body: string;
  try {
    body = JSON.stringify(await read());
  } catch (err) {
    console.error("stats: database read failed", err instanceof Error ? err.stack || err.message : String(err));
    return new Response(null, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  const answer = () =>
    new Response(body, {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${STATS_MAX_AGE}` },
    });
  if (cache && key) await cache.put(key, answer()).catch(warn("put"));
  return answer();
}
