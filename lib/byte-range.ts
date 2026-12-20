// One Range request answered from a file held in memory (RFC 9110, section 14). The Worker uses it for
// the files under /video/: Cloudflare's asset server ignores Range and sends the whole file, and Safari
// won't play a video from a server that does. No Cloudflare imports, so node:test runs it.
//
// One range only: a header asking for several is ignored and the whole file goes back (200), which the
// spec allows and every browser copes with. Never a multipart reply.

interface RangeInput {
  method: string;
  /** The request's headers: Range and If-Range are read. */
  headers: Headers;
  body: ArrayBuffer | Uint8Array<ArrayBuffer>;
  contentType: string;
  /** Headers every answer carries (ETag, Cache-Control, the security headers). */
  carry: Record<string, string> | Headers;
}

type Wanted = { start: number; end: number } | "unsatisfiable" | null;

// digits only: no sign, no space, no hex, no exponent; and never beyond what a number holds exactly
const DIGITS = /^\d{1,16}$/;
const toInt = (s: string): number | null => {
  if (!DIGITS.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
};

/** The one range a Range header asks for, "unsatisfiable", or null to ignore the header. */
export function parseRange(header: string, size: number): Wanted {
  const m = /^bytes=([^,]*)$/i.exec(header.trim());
  if (!m) return null; // another unit, several ranges, or not a range at all
  const dash = m[1].indexOf("-");
  if (dash < 0 || dash !== m[1].lastIndexOf("-")) return null;
  const first = m[1].slice(0, dash).trim();
  const last = m[1].slice(dash + 1).trim();
  if (first === "") {
    // bytes=-n: the last n bytes
    const n = toInt(last);
    if (n === null) return null;
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = toInt(first);
  if (start === null) return null;
  const end = last === "" ? size - 1 : toInt(last);
  if (end === null) return null;
  if (start > end || start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

/** If-Range holds when it is exactly a strong ETag the answer carries. With none, it never holds. */
function ifRangeHolds(ifRange: string | null, etag: string | null): boolean {
  if (ifRange === null) return true;
  return etag !== null && !etag.startsWith("W/") && ifRange.trim() === etag;
}

export function rangeResponse({ method, headers, body, contentType, carry }: RangeInput): Response {
  const out = new Headers(carry);
  if (method !== "GET" && method !== "HEAD") {
    out.set("Allow", "GET, HEAD");
    return new Response(null, { status: 405, headers: out });
  }
  const file = body instanceof Uint8Array ? body : new Uint8Array(body);
  const size = file.byteLength;
  out.set("Content-Type", contentType);
  out.set("Accept-Ranges", "bytes");

  const header = headers.get("Range");
  const wanted = header !== null && ifRangeHolds(headers.get("If-Range"), out.get("ETag")) ? parseRange(header, size) : null;
  const send = (status: number, part: Uint8Array<ArrayBuffer> | null) =>
    new Response(method === "HEAD" ? null : part, { status, headers: out });

  if (wanted === "unsatisfiable") {
    out.set("Content-Range", `bytes */${size}`);
    out.set("Content-Length", "0");
    return send(416, null);
  }
  if (wanted === null) {
    out.set("Content-Length", String(size));
    return send(200, file);
  }
  // subarray, not slice: a view onto the same memory, and never past the file's last byte
  const part = file.subarray(wanted.start, wanted.end + 1);
  out.set("Content-Range", `bytes ${wanted.start}-${wanted.end}/${size}`);
  out.set("Content-Length", String(part.byteLength));
  return send(206, part);
}
