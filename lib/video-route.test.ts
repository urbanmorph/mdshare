// /video/* goes to the Worker first (wrangler.jsonc assets.run_worker_first), which fetches the file
// from the assets and answers Range itself (lib/byte-range.ts). Here with a stand-in for the binding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serveVideo, VIDEO_CACHE_CONTROL, VIDEO_MAX_BYTES } from "./video-route.ts";

const FILE = new Uint8Array(765_960).map((_, i) => i % 251);
const ETAG = '"12bbf27e93002e0fdeefdebcd60bfa1a"';

/** A stand-in for env.ASSETS: one file, and a record of what was asked. */
function assets(files: Record<string, Uint8Array>, opts: { length?: boolean } = {}) {
  const asked: Request[] = [];
  return {
    asked,
    async fetch(req: Request) {
      asked.push(req);
      const file = files[new URL(req.url).pathname];
      if (!file) return new Response("not found", { status: 404 });
      const headers = new Headers({ "Content-Type": "video/mp4", ETag: ETAG, "Cache-Control": "public, max-age=0, must-revalidate" });
      if (opts.length !== false) headers.set("Content-Length", String(file.byteLength));
      // a stream, as the binding gives, in 64 KB chunks
      let at = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (at >= file.byteLength) return c.close();
          c.enqueue(file.slice(at, at + 65_536));
          at += 65_536;
        },
      });
      return new Response(req.method === "HEAD" ? null : body, { status: 200, headers });
    },
  };
}

const req = (path: string, init: RequestInit = {}) => new Request(`https://mdshare.live${path}`, init);

test("a range of the clip: 206 with the asset's type and ETag, and the clip's cache rule", async () => {
  const a = assets({ "/video/rooms-demo.mp4": FILE });
  const res = await serveVideo(req("/video/rooms-demo.mp4", { headers: { Range: "bytes=0-1" } }), a);
  assert.ok(res);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), "bytes 0-1/765960");
  assert.equal(res.headers.get("Content-Type"), "video/mp4");
  assert.equal(res.headers.get("ETag"), ETAG);
  assert.equal(res.headers.get("Cache-Control"), VIDEO_CACHE_CONTROL);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), FILE.slice(0, 2));
});

test("the asset is asked for with a plain GET: no Range, no conditions, so it always sends the whole file", async () => {
  const a = assets({ "/video/rooms-demo.mp4": FILE });
  await serveVideo(req("/video/rooms-demo.mp4?x=1", { method: "HEAD", headers: { Range: "bytes=0-1", "If-None-Match": ETAG, "If-Range": ETAG } }), a);
  assert.equal(a.asked.length, 1);
  assert.equal(a.asked[0].method, "GET");
  assert.equal(a.asked[0].url, "https://mdshare.live/video/rooms-demo.mp4");
  assert.deepEqual([...a.asked[0].headers.keys()], []);
});

test("no Range: 200, the whole clip, Accept-Ranges", async () => {
  const res = await serveVideo(req("/video/rooms-demo.mp4"), assets({ "/video/rooms-demo.mp4": FILE }));
  assert.equal(res?.status, 200);
  assert.equal(res?.headers.get("Accept-Ranges"), "bytes");
  assert.deepEqual(new Uint8Array(await res!.arrayBuffer()), FILE);
});

test("a missing file: null, so the Worker answers with the site's normal 404 page", async () => {
  assert.equal(await serveVideo(req("/video/nothing.mp4", { headers: { Range: "bytes=0-1" } }), assets({})), null);
});

test("POST: 405, and the assets are not asked", async () => {
  const a = assets({ "/video/rooms-demo.mp4": FILE });
  const res = await serveVideo(req("/video/rooms-demo.mp4", { method: "POST" }), a);
  assert.equal(res?.status, 405);
  assert.equal(res?.headers.get("Allow"), "GET, HEAD");
  assert.equal(a.asked.length, 0);
});

test("a file over 8 MB is not held in memory: it streams whole, 200, with no Range support", async () => {
  const big = new Uint8Array(VIDEO_MAX_BYTES + 1);
  for (const length of [true, false]) {
    const res = await serveVideo(req("/video/big.mp4", { headers: { Range: "bytes=0-1" } }), assets({ "/video/big.mp4": big }, { length }));
    assert.equal(res?.status, 200, `Content-Length given: ${length}`);
    assert.equal(res?.headers.get("Accept-Ranges"), "none");
    assert.equal(res?.headers.get("Content-Range"), null);
    assert.equal(res?.headers.get("Cache-Control"), VIDEO_CACHE_CONTROL);
    assert.equal((await res!.arrayBuffer()).byteLength, big.byteLength);
  }
});

test("with no Content-Length from the assets, a small file is still read and sliced", async () => {
  const res = await serveVideo(req("/video/rooms-demo.mp4", { headers: { Range: "bytes=-10" } }), assets({ "/video/rooms-demo.mp4": FILE }, { length: false }));
  assert.equal(res?.status, 206);
  assert.deepEqual(new Uint8Array(await res!.arrayBuffer()), FILE.slice(-10));
});

// The Worker's answer doesn't get public/_headers rules, so it sets the same value itself
// (lib/static-headers.test.ts keeps the /video/* rule equal to /img/*'s)
test("the cache rule is the one public/_headers gives /video/*", () => {
  const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  assert.ok(headers.includes(`\n/video/*\n  Cache-Control: ${VIDEO_CACHE_CONTROL}\n`));
});

test("only /video/* goes to the Worker first, on the live site and on staging", () => {
  const text = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  assert.deepEqual(config.assets.run_worker_first, ["/video/*"]);
  // wrangler copies assets into an environment that sets none (inheritable); if staging ever sets its own, it must match
  assert.deepEqual(config.env.staging.assets ?? config.assets, config.assets);
  const worker = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  assert.match(worker, /url\.pathname\.startsWith\(VIDEO_PATH\)[\s\S]*?await serveVideo\(request, env\.ASSETS\)/);
});
