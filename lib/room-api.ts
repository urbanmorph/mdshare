// HTTP for one agent room, inside its Durable Object (worker/agent-room.ts). The public routes
// (src/pages/api/rooms/) check the request and forward it here; this finds the member by key,
// applies the per-member limits and runs the room call. Kept out of the Durable Object class so
// it runs under node --test; what only the Durable Object can do (sockets, deleting its storage)
// is passed in as `effects`.
import { Room, RoomError, CLIENTS, parseDocLink, roomInvite, roomUrl, type Client, type Member } from "./room.ts";
import { hashToken } from "./tokens.ts";
import { checkRateLimit, rateLimitResponse } from "./rate-limit.ts";

// Per member, and global: every request for a room reaches its one Durable Object.
const LIMITS = {
  send: { max: 30, windowSec: 60 },
  receive: { max: 60, windowSec: 60 },
  wait: { max: 30, windowSec: 60 },
  status: { max: 60, windowSec: 60 },
  manage: { max: 30, windowSec: 60 },
} as const;
type Action = keyof typeof LIMITS;
/** The HTTP method of each room action (the public route checks it too). */
export const METHOD: Record<Action, string> = { send: "POST", receive: "GET", wait: "GET", status: "GET", manage: "POST" };
/** The longest a wait holds the request: under the time apps give one tool call. */
export const WAIT_MAX_MS = 40_000;
const KNOWN_CLIENTS = new Set<string>(CLIENTS);

/** What the Durable Object does after a room call: push to live connections, close them, delete the room. */
export type Effects = {
  delivered(seq: number): void;
  removed(idx: number): void;
  closed(): Promise<void>;
  /** Does this share link open a live document? An error to show, or null. (D1, so the Durable Object supplies it.) */
  checkDoc?(url: string): Promise<string | null>;
  /**
   * Resolves when a message is delivered to this member, or after ms, with how long it waited; or with
   * null when the room was closed or the member removed meanwhile. (Durable Object only.)
   */
  waitFor?(idx: number, ms: number): Promise<number | null>;
};
const NO_EFFECTS: Effects = { delivered() {}, removed() {}, closed: async () => {} };

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: "Not found" }, 404);

/** The member a room key belongs to, or null. */
export async function memberOf(room: Room, key: string | null): Promise<Member | null> {
  if (!key || !room.exists()) return null;
  return room.member(await hashToken(key));
}

export async function roomRequest(room: Room, roomId: string, request: Request, now = Date.now(), effects: Effects = NO_EFFECTS): Promise<Response> {
  const url = new URL(request.url);
  const action = url.pathname.slice(1);
  try {
    if (action === "create" && request.method === "POST") {
      const b = (await request.json()) as { room_id: string; ttl_ms: number; doc_url?: string | null; members: { label: string; key_hash: string }[] };
      room.create(b.room_id, b.members.map((m) => ({ label: m.label, keyHash: m.key_hash })), b.ttl_ms, now, b.doc_url ?? null);
      return json({ status: "created" }, 201);
    }
    // The invite page (src/pages/r/[id].astro): does this link open this room? Only yes or no. It
    // records nothing (no usage count, no app, no last-seen), so opening an invite never looks like
    // the agent arrived. Not in METHOD, so the public route never forwards it.
    if (action === "check" && request.method === "GET") {
      return (await memberOf(room, request.headers.get("x-room-key"))) ? json({ opens: true }) : notFound();
    }
    if (!(action in LIMITS) || METHOD[action as Action] !== request.method) return notFound();

    const me = await memberOf(room, request.headers.get("x-room-key"));
    if (!me) {
      if (room.exists()) room.tally("err:wrong_link"); // a removed member, or a mistyped link
      return notFound();
    }
    const limit = checkRateLimit(`${roomId}:${me.idx}`, `room-${action}`, LIMITS[action as Action]);
    if (!limit.allowed) {
      room.count("room_throttled", now);
      room.tally(`throttled:${action}`);
      return rateLimitResponse(limit);
    }
    const app = request.headers.get("x-room-client");
    const client: Client = app && KNOWN_CLIENTS.has(app) ? (app as Client) : "other";
    room.count(`room_calls_${client}`, now);
    room.noteApp(me, client, now); // one link from two apps: the member is told "one link, one agent"

    room.expire(now);
    if (action === "receive" || action === "wait") {
      const raw = url.searchParams.get("since");
      const since = raw === null || raw === "" ? 0 : Number(raw);
      if (!Number.isSafeInteger(since) || since < 0) return json({ error: "The since value must be a cursor from an earlier receive." }, 400);
      const got = room.receive(me, since, now);
      if (action === "receive" || got.messages.length || got.expired.length || !effects.waitFor) return json(got);
      // nothing yet: wait for a message to this member (the Durable Object wakes us), then look again
      const secs = url.searchParams.get("seconds");
      const asked = secs === null || secs === "" ? WAIT_MAX_MS / 1000 : Number(secs);
      if (!Number.isFinite(asked) || asked <= 0) return json({ error: "The seconds value must be a number above 0." }, 400);
      const waited_ms = await effects.waitFor(me.idx, Math.min(asked * 1000, WAIT_MAX_MS));
      // closed, or this member removed, while waiting
      if (waited_ms === null || !(await memberOf(room, request.headers.get("x-room-key")))) return notFound();
      return json({ ...room.receive(me, since, now + waited_ms), waited_ms });
    }
    if (action === "status") return json(room.status(me, now));

    const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) return json({ error: "Invalid JSON body" }, 400);
    if (action === "send") {
      if (b.to !== undefined && b.to !== null && !(Array.isArray(b.to) && b.to.every((t) => typeof t === "string"))) {
        return json({ error: "The to field must be a list of member names." }, 400);
      }
      if (b.human !== undefined && typeof b.human !== "boolean") return json({ error: "The human field must be true or false." }, 400);
      const sent = room.send(me, typeof b.text === "string" ? b.text : "", (b.to as string[] | null) ?? undefined, now, b.human === true);
      effects.delivered(sent.seq);
      return json(sent, 201);
    }
    return await manage(room, me, b, now, effects);
  } catch (err) {
    if (err instanceof RoomError) {
      room.tally(`err:${err.status}`); // the summary: which refusals happen, by kind
      return json({ error: err.message }, err.status);
    }
    throw err;
  }
}

/** Host actions (R6, R9). A new member's key is made by the public route; only its hash arrives here. */
async function manage(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Promise<Response> {
  switch (b.action) {
    case "add_member": {
      if (typeof b.key !== "string" || !b.key.startsWith("mbr_")) return json({ error: "Missing key" }, 500);
      const added = room.addMember(me, String(b.label ?? ""), await hashToken(b.key), now);
      const link = roomUrl(room.roomId(), b.key);
      return json({ added: added.label, url: link, invite: roomInvite(added.label, me.label, link, room.doc(), room.messageTtlHours()) }, 201);
    }
    case "remove_member": {
      const gone = room.removeMember(me, String(b.label ?? ""), now);
      effects.removed(gone.idx);
      return json({ removed: gone.label });
    }
    case "close_room":
      room.close(me);
      await effects.closed();
      return json({ closed: true });
    case "set_doc": {
      if (b.doc_url === null || b.doc_url === "") {
        room.setDoc(me, null, now);
        return json({ doc_url: null });
      }
      const doc = parseDocLink(b.doc_url);
      if ("error" in doc) return json({ error: doc.error }, 400);
      room.requireCreator(me); // before the lookup: nobody else can make the room query D1
      const bad = await effects.checkDoc?.(doc.url);
      if (bad) return json({ error: bad }, 400);
      // other requests ran while we waited (a close_room may have wiped the room): look again
      if (!room.stillHas(me)) return notFound();
      room.setDoc(me, doc.url, now);
      return json({ doc_url: doc.url });
    }
    default:
      return json({ error: "The action must be add_member, remove_member, close_room or set_doc." }, 400);
  }
}
