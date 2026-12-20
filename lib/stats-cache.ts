// GET /api/stats is public and the same for everyone, and the home page, /new and /agent-rooms ask for
// it on every visit. One database read serves every visitor at a Cloudflare location for a minute:
// the answer is kept in the Workers Cache API (caches.default), which is per data center and works
// on a custom domain such as mdshare.live, not on *.workers.dev (staging), where put and match do
// nothing and every request reads the database, as before.
// https://developers.cloudflare.com/workers/runtime-apis/cache/
//
// A hit is never sent as cache.match returns it: on mdshare.live its Cache-Control says the zone's
// Browser Cache TTL (public, max-age=14400, four hours) in place of the minute that was stored, as
// https://developers.cloudflare.com/cache/how-to/edge-browser-cache-ttl/ says Cloudflare does when an
// origin's max-age "is less than the Browser Cache TTL". The answer is built again from its body with
// this route's own headers. Age and CF-Cache-Status are passed on: with Age a browser keeps the
// answer only for what is left of the minute. Nothing else the cache added (Last-Modified) is.

/** Seconds a browser and the edge keep the answer. */
export const STATS_MAX_AGE = 60;

/** The part of caches.default this uses. */
export type EdgeCache = {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, response: Response): Promise<void>;
};

/** caches.default on the Workers runtime (the site's types know only the browser's CacheStorage); undefined elsewhere. */
export const edgeCache = (): EdgeCache | undefined => (globalThis as { caches?: { default?: EdgeCache } }).caches?.default;

/** The headers of every 200 answer, from the database or from the cache. */
const ownHeaders = () => new Headers({ "Content-Type": "application/json", "Cache-Control": `public, max-age=${STATS_MAX_AGE}` });

/** The headers of a cache hit that are passed on to the browser. */
const FROM_CACHE = ["Age", "CF-Cache-Status"];

/** A hit as a new response: its body, this route's headers, and FROM_CACHE. The hit's own headers can't be changed. */
function fromCache(hit: Response): Response {
  const headers = ownHeaders();
  for (const name of FROM_CACHE) {
    const value = hit.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(hit.body, { status: hit.status, headers });
}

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
    if (hit) return fromCache(hit);
  }
  let body: string;
  try {
    body = JSON.stringify(await read());
  } catch (err) {
    console.error("stats: database read failed", err instanceof Error ? err.stack || err.message : String(err));
    return new Response(null, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  const answer = () => new Response(body, { headers: ownHeaders() });
  if (cache && key) await cache.put(key, answer()).catch(warn("put"));
  return answer();
}
