// HTTP for one agent room, inside its Durable Object (worker/agent-room.ts). The public routes
// (src/pages/api/rooms/) check the request and forward it here; this finds the member by key,
// applies the per-member limits and runs the room call. Kept out of the Durable Object class so
// it runs under node --test.
import { Room, RoomError } from "./room.ts";
import { hashToken } from "./tokens.ts";
import { checkRateLimit, rateLimitResponse } from "./rate-limit.ts";

// Per member, and global: every request for a room reaches its one Durable Object.
const LIMITS = {
  send: { max: 30, windowSec: 60 },
  receive: { max: 60, windowSec: 60 },
  status: { max: 60, windowSec: 60 },
} as const;
type Action = keyof typeof LIMITS;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: "Not found" }, 404);

export async function roomRequest(room: Room, roomId: string, request: Request, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  const action = url.pathname.slice(1);
  try {
    if (action === "create" && request.method === "POST") {
      const b = (await request.json()) as { room_id: string; ttl_ms: number; members: { label: string; key_hash: string }[] };
      room.create(b.room_id, b.members.map((m) => ({ label: m.label, keyHash: m.key_hash })), b.ttl_ms, now);
      return json({ status: "created" }, 201);
    }
    if (!(action in LIMITS)) return notFound();

    const key = request.headers.get("x-room-key");
    if (!key || !room.exists()) return notFound();
    const me = room.member(await hashToken(key));
    if (!me) return notFound();
    const limit = checkRateLimit(`${roomId}:${me.idx}`, `room-${action}`, LIMITS[action as Action]);
    if (!limit.allowed) return rateLimitResponse(limit);

    room.expire(now);
    if (action === "send") {
      if (request.method !== "POST") return notFound();
      const b = (await request.json().catch(() => null)) as { text?: unknown; to?: unknown } | null;
      if (!b || typeof b !== "object") return json({ error: "Invalid JSON body" }, 400);
      if (b.to !== undefined && b.to !== null && !(Array.isArray(b.to) && b.to.every((t) => typeof t === "string"))) {
        return json({ error: "to must be a list of member names" }, 400);
      }
      return json(room.send(me, typeof b.text === "string" ? b.text : "", (b.to as string[] | null) ?? undefined, now), 201);
    }
    if (action === "receive") {
      const raw = url.searchParams.get("since");
      const since = raw === null || raw === "" ? 0 : Number(raw);
      if (!Number.isSafeInteger(since) || since < 0) return json({ error: "since must be a cursor from an earlier receive" }, 400);
      return json(room.receive(me, since, now));
    }
    return json(room.status(me, now));
  } catch (err) {
    if (err instanceof RoomError) return json({ error: err.message }, err.status);
    throw err;
  }
}
