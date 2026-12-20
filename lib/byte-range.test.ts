// Byte ranges for the files the Worker serves itself (/video/*): Cloudflare's asset server answers a
// Range request with the whole file (200), and Safari will not play a video from a server that does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rangeResponse } from "./byte-range.ts";

const SIZE = 765_960; // the rooms clip
const FILE = new Uint8Array(SIZE).map((_, i) => i % 251);
const ETAG = '"12bbf27e93002e0fdeefdebcd60bfa1a"';

function answer(range: string | null, opts: { method?: string; ifRange?: string; etag?: string | null; body?: Uint8Array<ArrayBuffer> | ArrayBuffer } = {}) {
  const headers = new Headers();
  if (range !== null) headers.set("Range", range);
  if (opts.ifRange !== undefined) headers.set("If-Range", opts.ifRange);
  const carry: Record<string, string> = { "Cache-Control": "public, max-age=86400", "X-Frame-Options": "DENY" };
  if (opts.etag !== null) carry.ETag = opts.etag ?? ETAG;
  return rangeResponse({ method: opts.method ?? "GET", headers, body: opts.body ?? FILE, contentType: "video/mp4", carry });
}

async function bytes(res: Response) {
  return new Uint8Array(await res.arrayBuffer());
}

async function expectWhole(res: Response, size = SIZE) {
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.equal(res.headers.get("Content-Length"), String(size));
  assert.equal(res.headers.get("Content-Range"), null);
  assert.equal(res.headers.get("Content-Type"), "video/mp4");
  const got = await bytes(res);
  assert.equal(got.length, size);
  assert.deepEqual(got, FILE.subarray(0, size));
}

async function expectSlice(res: Response, start: number, end: number) {
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), `bytes ${start}-${end}/${SIZE}`);
  assert.equal(res.headers.get("Content-Length"), String(end - start + 1));
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.equal(res.headers.get("Content-Type"), "video/mp4");
  assert.deepEqual(await bytes(res), FILE.slice(start, end + 1));
}

async function expectUnsatisfiable(res: Response) {
  assert.equal(res.status, 416);
  assert.equal(res.headers.get("Content-Range"), `bytes */${SIZE}`);
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.equal((await bytes(res)).length, 0);
}

test("no Range: 200, the whole file, Accept-Ranges and Content-Length", async () => {
  await expectWhole(answer(null));
});

test("the headers to carry over are kept: ETag, Cache-Control, the security headers", () => {
  for (const res of [answer(null), answer("bytes=0-1"), answer("bytes=900000-")]) {
    assert.equal(res.headers.get("ETag"), ETAG);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=86400");
    assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  }
});

test("bytes=a-b: 206 with that slice", async () => {
  await expectSlice(answer("bytes=100-199"), 100, 199);
});

test("Safari's first request, bytes=0-1: the first two bytes", async () => {
  await expectSlice(answer("bytes=0-1"), 0, 1);
});

test("Chrome's first request, bytes=0-: 206 for the whole file", async () => {
  await expectSlice(answer("bytes=0-"), 0, SIZE - 1);
});

test("bytes=a-: from a to the end", async () => {
  await expectSlice(answer("bytes=765000-"), 765_000, SIZE - 1);
});

test("the last byte alone", async () => {
  await expectSlice(answer("bytes=765959-765959"), SIZE - 1, SIZE - 1);
});

test("an end past the file's end is clamped to the last byte", async () => {
  await expectSlice(answer("bytes=765900-9999999"), 765_900, SIZE - 1);
});

test("bytes=-n: the last n bytes", async () => {
  await expectSlice(answer("bytes=-500"), SIZE - 500, SIZE - 1);
});

test("a suffix longer than the file: the whole file, as 206", async () => {
  await expectSlice(answer("bytes=-9999999"), 0, SIZE - 1);
});

test("unsatisfiable: a start at or past the size, a > b, a zero-length suffix: 416, bytes */size, no body", async () => {
  for (const r of ["bytes=765960-", "bytes=900000-", "bytes=765960-765970", "bytes=10-5", "bytes=-0"]) {
    await expectUnsatisfiable(answer(r));
  }
});

test("an empty file: every range is unsatisfiable, and no Range is a 200 of nothing", async () => {
  const empty = rangeResponse({ method: "GET", headers: new Headers({ Range: "bytes=-5" }), body: new Uint8Array(0), contentType: "video/mp4", carry: {} });
  assert.equal(empty.status, 416);
  assert.equal(empty.headers.get("Content-Range"), "bytes */0");
  const whole = rangeResponse({ method: "GET", headers: new Headers(), body: new Uint8Array(0), contentType: "video/mp4", carry: {} });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("Content-Length"), "0");
});

test("malformed, another unit, or several ranges: the header is ignored and the whole file comes back (never multipart)", async () => {
  for (const r of [
    "bytes=0-1,5-9", "bytes=0-1, 5-9", "items=0-1", "bytes 0-1", "bytes=", "bytes=-", "bytes=a-b", "bytes=+1-5", "bytes=1--5",
    "bytes=-+5", "bytes=0x10-20", "bytes=1.5-2", "bytes=1e3-", "bytes=0-1-2",
    `bytes=0-${"9".repeat(17)}`, `bytes=${Number.MAX_SAFE_INTEGER + 2}-`, `bytes=-${"9".repeat(17)}`,
  ]) {
    const res = answer(r);
    assert.equal(res.headers.get("Content-Type"), "video/mp4", r);
    await expectWhole(res);
  }
});

test("the unit is case-insensitive, and space around the header is allowed", async () => {
  await expectSlice(answer("Bytes=0-1"), 0, 1);
  await expectSlice(answer(" bytes=0-1 "), 0, 1);
});

test("HEAD: the same status and headers, with no body", async () => {
  const whole = answer(null, { method: "HEAD" });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("Content-Length"), String(SIZE));
  assert.equal(whole.headers.get("Accept-Ranges"), "bytes");
  assert.equal(whole.body, null);
  const part = answer("bytes=0-1", { method: "HEAD" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("Content-Range"), `bytes 0-1/${SIZE}`);
  assert.equal(part.headers.get("Content-Length"), "2");
  assert.equal(part.body, null);
  const none = answer("bytes=900000-", { method: "HEAD" });
  assert.equal(none.status, 416);
  assert.equal(none.body, null);
});

test("any method but GET or HEAD: 405 with Allow", async () => {
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
    const res = answer("bytes=0-1", { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("Allow"), "GET, HEAD");
    assert.equal((await bytes(res)).length, 0);
  }
});

test("If-Range: the range only when it is exactly the ETag; otherwise the whole file", async () => {
  await expectSlice(answer("bytes=0-1", { ifRange: ETAG }), 0, 1);
  for (const v of ['"something-else"', `W/${ETAG}`, "Sat, 20 Dec 2026 07:20:52 GMT", ETAG.slice(1, -1), ""]) {
    await expectWhole(answer("bytes=0-1", { ifRange: v }));
  }
});

test("If-Range with no ETag to compare, or a weak one: never a match", async () => {
  await expectWhole(answer("bytes=0-1", { ifRange: ETAG, etag: null }));
  await expectWhole(answer("bytes=0-1", { ifRange: `W/${ETAG}`, etag: `W/${ETAG}` }));
});

test("an ArrayBuffer works as well as a Uint8Array, and a slice never reads past it", async () => {
  await expectSlice(answer("bytes=765950-", { body: FILE.buffer }), 765_950, SIZE - 1);
  // a view onto part of a larger buffer: only the view's bytes are the file
  const big = new Uint8Array(SIZE + 100).map((_, i) => (i < 50 ? 255 : (i - 50) % 251));
  const view = big.subarray(50, 50 + SIZE);
  const res = rangeResponse({ method: "GET", headers: new Headers({ Range: "bytes=-10" }), body: view, contentType: "video/mp4", carry: {} });
  assert.equal(res.headers.get("Content-Range"), `bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), FILE.slice(SIZE - 10));
});
