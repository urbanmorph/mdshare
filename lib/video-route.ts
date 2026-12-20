// The files under /video/, answered by the Worker: wrangler.jsonc sends only /video/* to it first
// (assets.run_worker_first), because Cloudflare's asset server ignores Range and Safari then won't play
// the video. The Worker fetches the file from the assets and answers Range itself (lib/byte-range.ts).
// src/worker.ts adds the security headers, as for any answer of its own.
import { rangeResponse } from "./byte-range.ts";

export const VIDEO_PATH = "/video/";

/** public/_headers gives /video/* the same rule, but it doesn't apply to an answer from the Worker. */
export const VIDEO_CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=604800";

/** Larger files are streamed whole and never held in memory: a Worker has 128 MB for all the requests
 *  it serves at once, and the rooms clip is 0.77 MB. */
export const VIDEO_MAX_BYTES = 8 * 1024 * 1024;

interface Assets {
  fetch(request: Request): Promise<Response>;
}

/** The file's bytes, or, past `max`, a stream of the whole file (what was read, then the rest). */
async function readUpTo(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total > max) {
      return new ReadableStream<Uint8Array>({
        start(c) { for (const chunk of chunks) c.enqueue(chunk); },
        async pull(c) {
          const next = await reader.read();
          if (next.done) c.close();
          else c.enqueue(next.value);
        },
        cancel: (reason) => reader.cancel(reason),
      });
    }
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** The answer for a request under /video/, or null when there is no such file (the site's 404 then). */
export async function serveVideo(request: Request, assets: Assets): Promise<Response | null> {
  const carry = new Headers({ "Cache-Control": VIDEO_CACHE_CONTROL });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return rangeResponse({ method: request.method, headers: request.headers, body: new Uint8Array(0), contentType: "", carry });
  }
  // A plain GET for the file: without Range or If-None-Match the asset server always sends all of it
  const url = new URL(request.url);
  const asset = await assets.fetch(new Request(new URL(url.pathname, url.origin), { method: "GET" }));
  if (asset.status === 404) {
    await asset.body?.cancel();
    return null;
  }
  if (!asset.ok || !asset.body) return asset;

  const etag = asset.headers.get("ETag");
  if (etag) carry.set("ETag", etag);
  const contentType = asset.headers.get("Content-Type") ?? "application/octet-stream";
  const length = Number(asset.headers.get("Content-Length") ?? NaN);
  const body = length > VIDEO_MAX_BYTES ? asset.body : await readUpTo(asset.body, VIDEO_MAX_BYTES);

  if (body instanceof ReadableStream) {
    // too large to hold: the whole file, as the asset server sent it, and no ranges
    carry.set("Content-Type", contentType);
    carry.set("Accept-Ranges", "none");
    if (Number.isFinite(length)) carry.set("Content-Length", String(length));
    if (request.method === "HEAD") await body.cancel();
    return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: carry });
  }
  return rangeResponse({ method: request.method, headers: request.headers, body, contentType, carry });
}
