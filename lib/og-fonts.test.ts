import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { loadFontSubset, fontCacheSize, FONT_CACHE_MAX } from "./og-fonts.ts";

const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const fakeFonts = () => {
  globalThis.fetch = (async (url: string) =>
    String(url).includes("css2")
      ? new Response("@font-face { src: url(https://fonts.gstatic.com/x.woff2) }")
      : new Response(new Uint8Array([1, 2, 3]))) as typeof fetch;
};

test("a font subset is fetched once, then served from the cache", async () => {
  let calls = 0;
  fakeFonts();
  const inner = globalThis.fetch;
  globalThis.fetch = ((...a: Parameters<typeof fetch>) => (calls++, inner(...a))) as typeof fetch;
  assert.deepEqual(await loadFontSubset("Noto Sans", 700, "same"), new Uint8Array([1, 2, 3]));
  await loadFontSubset("Noto Sans", 700, "same");
  assert.equal(calls, 2, "css + font, once");
});

test("the cache stays bounded however many different titles are rendered", async () => {
  fakeFonts();
  for (let i = 0; i < FONT_CACHE_MAX + 25; i++) await loadFontSubset("Noto Sans", 700, `title ${i}`);
  assert.ok(fontCacheSize() <= FONT_CACHE_MAX);
});

test("a font server that never answers gives up (null, so the card uses its fallback)", async () => {
  globalThis.fetch = ((_u: string, init?: RequestInit) =>
    new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
  const keepAlive = setInterval(() => {}, 50);
  const t = Date.now();
  assert.equal(await loadFontSubset("Noto Sans", 700, "slow", 200), null);
  clearInterval(keepAlive);
  assert.ok(Date.now() - t < 2000);
});

test("a failed answer isn't cached as a font", async () => {
  globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
  assert.equal(await loadFontSubset("Noto Sans", 700, "err"), null);
});
