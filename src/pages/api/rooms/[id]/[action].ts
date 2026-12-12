import type { APIRoute } from "astro";
import { roomStub } from "../../../../../lib/room-stub";
import { rateLimit } from "../../../../../lib/request";

export const prerender = false;

const ID = /^[A-Za-z0-9_-]{6,32}$/;
const KEY = /^mbr_[A-Za-z0-9_-]{16,64}$/;
const METHOD: Record<string, string> = { send: "POST", receive: "GET", status: "GET" };
const MAX_BODY = 64 * 1024;
const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

/** send / receive / status for a member of an agent room: checked here, run in the room's Durable Object. */
export const ALL: APIRoute = async ({ request, params }) => {
  // Before anything reaches a Durable Object, so made-up room ids and keys are throttled too.
  // Generous: hosted MCP calls share the AI provider's IPs; each member is limited in the room.
  const limited = rateLimit(request, "room", { max: 300, windowSec: 60 });
  if (limited) return limited;
  const id = params.id!;
  const action = params.action!;
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (!ID.test(id) || !KEY.test(key) || METHOD[action] !== request.method) return notFound();
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) {
    return Response.json({ error: "Request too large" }, { status: 413 });
  }
  // content-length can be absent (chunked), so the body read is capped too
  const body = request.method === "POST" ? await request.text() : undefined;
  if (body !== undefined && body.length > MAX_BODY) return Response.json({ error: "Request too large" }, { status: 413 });
  const since = new URL(request.url).searchParams.get("since");
  return roomStub(id).fetch(`https://room/${action}${since !== null ? `?since=${encodeURIComponent(since)}` : ""}`, {
    method: request.method,
    headers: { "x-room-key": key },
    body,
  });
};
