import type { APIRoute } from "astro";
import { roomStub } from "../../../../../lib/room-stub";
import { rateLimit } from "../../../../../lib/request";
import { isSessionGone } from "../../../../../lib/ws-errors";
import { roomRestarting } from "../../../../../lib/room-stub";
import { METHOD } from "../../../../../lib/room-api";
import { ROOM_ID, MEMBER_KEY, clientOf } from "../../../../../lib/room";
import { generateMemberKey } from "../../../../../lib/tokens";

export const prerender = false;

const MAX_BODY = 64 * 1024;
const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

/** send / receive / status / manage (host actions) for a member of an agent room: checked here, run in the room's Durable Object. */
export const ALL: APIRoute = async ({ request, params }) => {
  // Before anything reaches a Durable Object, so made-up room ids and keys are throttled too.
  // Generous: hosted MCP calls share the AI provider's IPs; each member is limited in the room.
  const limited = rateLimit(request, "room", { max: 300, windowSec: 60 });
  if (limited) return limited;
  const id = params.id!;
  const action = params.action!;
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (!ROOM_ID.test(id) || !MEMBER_KEY.test(key) || (METHOD as Record<string, string>)[action] !== request.method) return notFound();
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) {
    return Response.json({ error: "Request too large" }, { status: 413 });
  }
  // content-length can be absent (chunked), so the body read is capped too
  let body = request.method === "POST" ? await request.text() : undefined;
  if (body !== undefined && body.length > MAX_BODY) return Response.json({ error: "Request too large" }, { status: 413 });
  if (action === "manage") body = manageBody(body!); // the room checks a doc_url, after the creator check
  // only the room's own parameters go on (never the key, which travels in a header)
  const from = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const p of ["since", "seconds"]) if (from.get(p) !== null) query.set(p, from.get(p)!);
  try {
    return await roomStub(id).fetch(`https://room/${action}${query.size ? `?${query}` : ""}`, {
      method: request.method,
      headers: { "x-room-key": key, "x-room-client": clientOf(`${request.headers.get("x-room-client") ?? ""} ${request.headers.get("user-agent") ?? ""}`) },
      body,
    });
  } catch (err) {
    // the room's Durable Object restarted under the request (a deploy, Cloudflare maintenance): retry
    if (isSessionGone(err)) return roomRestarting();
    throw err;
  }
};

/** Only the fields a host action takes; a new member's key is always made here, never by the caller. */
function manageBody(text: string): string {
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(text);
  } catch {
    return "null";
  }
  if (!b || typeof b !== "object") return "null";
  return JSON.stringify({
    action: b.action,
    label: b.label,
    doc_url: b.doc_url,
    ...(b.action === "add_member" ? { key: generateMemberKey() } : {}),
  });
}
