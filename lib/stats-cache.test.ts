// GET /api/stats through the Workers Cache API (lib/stats-cache.ts). The fake cache below does what
// https://developers.cloudflare.com/workers/runtime-apis/cache/ says caches.default does: a key is a
// GET request's URL, put throws for any other method, a response is kept for its Cache-Control
// max-age, and one that says no-store is not kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeCache, statsResponse, STATS_MAX_AGE, type EdgeCache } from "./stats-cache.ts";

const STATS = { documents_created: 4200, comments_posted: 510, rooms: { created: 3, delivery_rate: null } };

function fakeCache() {
  let now = 0;
  const entries = new Map<string, { body: string; init: ResponseInit; until: number }>();
  const keys: Request[] = [];
  const cache: EdgeCache = {
    async match(key) {
      keys.push(key);
      const e = entries.get(key.url);
      if (key.method !== "GET" || !e || e.until <= now) return undefined;
      return new Response(e.body, e.init);
    },
    async put(key, response) {
      keys.push(key);
      if (key.method !== "GET") throw new TypeError("Cannot cache response to non-GET request.");
      const cc = response.headers.get("Cache-Control") ?? "";
      const maxAge = Number(/max-age=(\d+)/.exec(cc)?.[1] ?? 0);
      if (/no-store/.test(cc) || !maxAge) return;
      const init = { status: response.status, headers: Object.fromEntries(response.headers) };
      entries.set(key.url, { body: await response.text(), init, until: now + maxAge * 1000 });
    },
  };
  return { cache, entries, keys, advance: (ms: number) => { now += ms; } };
}

function counted(answer: () => Promise<unknown> = async () => STATS) {
  const read = async () => { read.calls++; return answer(); };
  read.calls = 0;
  return read;
}

const get = (path = "/api/stats", init?: RequestInit) => new Request(`https://mdshare.live${path}`, init);

test("two requests within the window make one database read, with the same bytes and headers", async () => {
  const { cache } = fakeCache();
  const read = counted();
  const first = await statsResponse(get(), read, cache);
  const second = await statsResponse(get(), read, cache);
  assert.equal(read.calls, 1);
  const before = await Response.json(STATS).text(); // what the route answered before this change
  assert.equal(await first.text(), before);
  assert.equal(await second.text(), before);
  assert.deepEqual(Object.fromEntries(second.headers), Object.fromEntries(first.headers));
});

test("after the window the next request reads the database again", async () => {
  const { cache, advance } = fakeCache();
  const read = counted();
  await statsResponse(get(), read, cache);
  advance(STATS_MAX_AGE * 1000 - 1);
  await statsResponse(get(), read, cache);
  assert.equal(read.calls, 1, "still inside the window");
  advance(1);
  await statsResponse(get(), read, cache);
  assert.equal(read.calls, 2);
});

test("the answer: JSON, kept a minute by browsers and the edge, and nothing else (no CORS, no security headers yet)", async () => {
  const { cache } = fakeCache();
  const res = await statsResponse(get(), counted(), cache);
  assert.equal(STATS_MAX_AGE, 60);
  assert.equal(res.status, 200);
  // the Worker (src/worker.ts) sets the security headers on every response, cached or not, with headers.set
  assert.deepEqual(Object.fromEntries(res.headers), { "cache-control": "public, max-age=60", "content-type": "application/json" });
});

test("a database error answers as before (500, no body), says no-store, and is not kept", async () => {
  const { cache, entries } = fakeCache();
  let fail = true;
  const read = counted(async () => { if (fail) throw new Error("D1_ERROR: database unavailable"); return STATS; });
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    const res = await statsResponse(get(), read, cache);
    assert.equal(res.status, 500);
    assert.equal(await res.text(), "");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1, "the error is logged, as Astro logged it before");
  assert.equal(entries.size, 0, "nothing kept");
  fail = false;
  const next = await statsResponse(get(), read, cache);
  assert.equal(next.status, 200);
  assert.equal(read.calls, 2, "the next request reads again");
});

test("a query string or request headers make no second entry and do not get past the cache", async () => {
  const { cache, entries, keys } = fakeCache();
  const read = counted();
  await statsResponse(get("/api/stats?x=1"), read, cache);
  await statsResponse(get("/api/stats?y=2", { headers: { Range: "bytes=0-1", "If-None-Match": "*", Cookie: "a=b" } }), read, cache);
  await statsResponse(get(), read, cache);
  assert.equal(read.calls, 1);
  assert.deepEqual([...entries.keys()], ["https://mdshare.live/api/stats"]);
  for (const key of keys) {
    assert.equal(key.url, "https://mdshare.live/api/stats");
    assert.equal(key.method, "GET");
    assert.deepEqual([...key.headers.keys()], [], "the key carries none of the caller's headers");
  }
});

test("only GET is served from the cache: HEAD reads the database, as it did before, and keeps nothing", async () => {
  const { cache, entries, keys } = fakeCache();
  const read = counted();
  const res = await statsResponse(get("/api/stats", { method: "HEAD" }), read, cache);
  assert.equal(res.status, 200);
  assert.equal(read.calls, 1);
  assert.equal(entries.size, 0);
  assert.equal(keys.length, 0, "the cache is not asked");
});

test("without a cache (tests, Node) every request reads the database and answers the same", async () => {
  assert.equal(edgeCache(), undefined, "Node has no caches.default");
  const read = counted();
  const a = await statsResponse(get(), read, undefined);
  const b = await statsResponse(get(), read, undefined);
  assert.equal(read.calls, 2);
  assert.equal(await a.text(), await b.text());
  assert.equal(a.headers.get("Cache-Control"), "public, max-age=60");
});

test("a cache that fails never fails the request: the answer comes from the database", async () => {
  const broken: EdgeCache = {
    match: async () => { throw new Error("cache down"); },
    put: async () => { throw new Error("cache down"); },
  };
  const warnings: unknown[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    const res = await statsResponse(get(), counted(), broken);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), await Response.json(STATS).text());
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 2, "match and put each say they failed");
});
