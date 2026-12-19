import type { APIRoute } from "astro";
import { roomStub } from "../../../../../lib/room-stub";
import { rateLimit } from "../../../../../lib/request";
import { isSessionGone } from "../../../../../lib/ws-errors";
import { roomRestarting } from "../../../../../lib/room-stub";
import { METHOD } from "../../../../../lib/room-api";
import { ROOM_ID, MEMBER_KEY, clientOf } from "../../../../../lib/room";
import { generateMemberKey } from "../../../../../lib/tokens";
import { getDB, rateLimitSalt } from "../../../../../lib/db";
import { checkDurableRateLimit, peekDurableRateLimit, rateLimitResponse } from "../../../../../lib/rate-limit";
import { clientIp } from "../../../../../lib/request";
import { FILE_LIMITS } from "../../../../../lib/room-files";
import { roomFeatures } from "../../../../../lib/room-features";
import { sendBody } from "../../../../../lib/room-bodies";
import { env } from "cloudflare:workers";

export const prerender = false;

const MAX_BODY = 64 * 1024;
/** A file upload (lib/room-files.ts): the largest file, plus room for nothing else. */
const MAX_UPLOAD = FILE_LIMITS.documentBytes;
/** Files one person may upload a day, across all rooms (durable, so it holds across the edge). */
const UPLOADS_PER_DAY = 200;
/** Recordings one address may start a day. Each can make up to 10 documents with no other limit on
 *  them; generous, because ChatGPT and claude.ai users share addresses. It counts recordings the room
 *  started, not attempts: the route can't see who is calling, so counting attempts would let anyone use
 *  up the allowance of everyone behind a shared address with calls to rooms that don't exist. */
const RECORDINGS_PER_DAY = 100;
const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

/** send / receive / status / manage (host actions) / upload / file for a member of an agent room: checked here, run in the room's Durable Object. */
export const ALL: APIRoute = async ({ request, params }) => {
  // Before anything reaches a Durable Object, so made-up room ids and keys are throttled too.
  // Generous: hosted MCP calls share the AI provider's IPs; each member is limited in the room.
  const limited = rateLimit(request, "room", { max: 300, windowSec: 60 });
  if (limited) return limited;
  const id = params.id!;
  const action = params.action!;
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (!ROOM_ID.test(id) || !MEMBER_KEY.test(key) || (METHOD as Record<string, string>)[action] !== request.method) return notFound();
  const upload = action === "upload";
  const max = upload ? MAX_UPLOAD : MAX_BODY;
  const tooLarge = () =>
    Response.json({ error: upload ? `The file is too large: at most ${MAX_UPLOAD / 1024 / 1024} MB.` : "Request too large" }, { status: 413 });
  if (Number(request.headers.get("content-length") ?? 0) > max) return tooLarge();
  if (upload) {
    const daily = await checkDurableRateLimit(getDB(), clientIp(request), "room-upload-daily", { max: UPLOADS_PER_DAY, windowSec: 86400 }, rateLimitSalt());
    if (!daily.allowed) return rateLimitResponse(daily);
  }
  // content-length can be absent (chunked), so the body read is capped too
  let body: string | ArrayBuffer | undefined = request.method !== "POST" ? undefined : upload ? await request.arrayBuffer() : await request.text();
  if (body !== undefined && (typeof body === "string" ? body.length : body.byteLength) > max) return tooLarge();
  // only where recording is switched on: where it is off, the action is answered as any unknown one, with no trace
  const starting = action === "manage" && recordingOn() && parsed(body as string)?.action === "start_recording";
  const perDay = { max: RECORDINGS_PER_DAY, windowSec: 86400 };
  if (starting) {
    const daily = await peekDurableRateLimit(getDB(), clientIp(request), "room-recording-daily", perDay, rateLimitSalt());
    if (!daily.allowed) return rateLimitResponse(daily);
  }
  if (action === "send") body = sendBody(body as string, tasksOn());
  if (action === "task") body = taskBody(body as string);
  if (action === "manage") body = manageBody(body as string); // the room checks a doc_url, after the creator check
  if (action === "member") body = memberBody(body as string);
  // only the room's own parameters go on (never the key, which travels in a header)
  const from = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const p of ["since", "seconds", "file", "peek"]) if (from.get(p) !== null) query.set(p, from.get(p)!);
  try {
    const res = await roomStub(id).fetch(`https://room/${action}${query.size ? `?${query}` : ""}`, {
      method: request.method,
      headers: {
        "x-room-key": key,
        "x-room-client": clientOf(`${request.headers.get("x-room-client") ?? ""} ${request.headers.get("user-agent") ?? ""}`),
        // an upload's file name, short (lib/room-files.ts cleans it)
        ...(upload ? { "x-file-name": (request.headers.get("x-file-name") ?? "").slice(0, 600) } : {}),
      },
      body,
    });
    // a recording that started counts toward the day's allowance; one the room refused does not
    if (starting && res.status === 201) {
      await checkDurableRateLimit(getDB(), clientIp(request), "room-recording-daily", perDay, rateLimitSalt()).catch(() => {});
    }
    return res;
  } catch (err) {
    // the room's Durable Object restarted under the request (a deploy, Cloudflare maintenance): retry
    if (isSessionGone(err)) return roomRestarting();
    throw err;
  }
};

/** Whether the `recording` feature is switched on here (lib/room-features.ts). */
const recordingOn = () => roomFeatures((env as { ROOM_FEATURES?: string }).ROOM_FEATURES).has("recording");
/** Whether the `tasks` feature is switched on here. */
const tasksOn = () => roomFeatures((env as { ROOM_FEATURES?: string }).ROOM_FEATURES).has("tasks");

/** A JSON body as an object, or null. */
function parsed(text: string): Record<string, unknown> | null {
  try {
    const b = JSON.parse(text) as unknown;
    return b && typeof b === "object" ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Only the fields a task action takes. */
function taskBody(text: string): string {
  const b = parsed(text);
  if (!b) return "null";
  return JSON.stringify({
    action: b.action,
    text: b.text,
    role: b.role,
    claim_minutes: b.claim_minutes,
    number: b.number,
    human: b.human,
  });
}

/** Only the fields a host action takes; a new member's key is always made here, never by the caller. */
function manageBody(text: string): string {
  const b = parsed(text);
  if (!b) return "null";
  return JSON.stringify({
    action: b.action,
    label: b.label,
    doc_url: b.doc_url,
    brief_url: b.brief_url,
    roles: b.roles,
    name: b.name,
    human: b.human,
    ...(b.action === "add_member" ? { key: generateMemberKey() } : {}),
  });
}

/** Only the fields a member's own action takes. */
function memberBody(text: string): string {
  const b = parsed(text);
  if (!b) return "null";
  return JSON.stringify({
    action: b.action,
    hash: b.hash,
    status: b.status,
    until: b.until,
    minutes: b.minutes,
    human: b.human,
  });
}
