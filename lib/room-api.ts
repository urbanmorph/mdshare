// HTTP for one agent room, inside its Durable Object (worker/agent-room.ts). The public routes
// (src/pages/api/rooms/) check the request and forward it here; this finds the member by key,
// applies the per-member limits and runs the room call. Kept out of the Durable Object class so
// it runs under node --test; what only the Durable Object can do (sockets, deleting its storage)
// is passed in as `effects`.
import { Room, RoomError, CLIENTS, parseDocLink, roomInvite, roomUrl, type Client, type Member } from "./room.ts";
import { hashToken } from "./tokens.ts";
import { checkRateLimit, rateLimitResponse } from "./rate-limit.ts";
import { checkFile } from "./room-files.ts";

// Per member, and global: every request for a room reaches its one Durable Object.
const LIMITS = {
  send: { max: 30, windowSec: 60 },
  receive: { max: 60, windowSec: 60 },
  wait: { max: 30, windowSec: 60 },
  status: { max: 60, windowSec: 60 },
  manage: { max: 30, windowSec: 60 },
  member: { max: 30, windowSec: 60 },
  upload: { max: 20, windowSec: 60 },
  file: { max: 60, windowSec: 60 },
} as const;
type Action = keyof typeof LIMITS;
/** The HTTP method of each room action (the public route checks it too). */
export const METHOD: Record<Action, string> = { send: "POST", receive: "GET", wait: "GET", status: "GET", manage: "POST", member: "POST", upload: "POST", file: "GET" };
/** The actions whose request carries a JSON body. */
const JSON_BODY = new Set<string>(["send", "manage", "member"]);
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
  /** Stores a file's bytes (R2), under the room. (Durable Object only.) */
  putFile?(id: string, bytes: Uint8Array, mime: string): Promise<void>;
  /** A stored file's bytes, or null if it's gone. (Durable Object only.) */
  getFile?(id: string): Promise<BodyInit | null>;
};
const NO_EFFECTS: Effects = { delivered() {}, removed() {}, closed: async () => {} };

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: "Not found" }, 404);

/**
 * Hands the room's new events to live connections, with a message just sent if there is one, lowest
 * number first. A connection confirms "everything up to N" when it acknowledges message N, so an
 * event pushed after a later message would be confirmed unseen. Call it before the next wait.
 */
export function push(room: Room, effects: Pick<Effects, "delivered">, sent?: number) {
  const seqs = room.takeEmitted();
  if (sent !== undefined) seqs.push(sent);
  for (const seq of seqs.sort((a, b) => a - b)) effects.delivered(seq);
}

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
    // the member route exists only once a feature that uses it is switched on (lib/room-features.ts)
    if (action === "member" && !room.features.has("managers")) return notFound();

    // Read the body before the member is looked up: reading is a wait, other requests run during it,
    // and a member found before it may have been removed by the time it ends. From the lookup below
    // to the room call, nothing waits.
    const body = JSON_BODY.has(action) ? ((await request.json().catch(() => null)) as unknown) : undefined;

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
    push(room, effects);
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
    if (action === "upload") return await upload(room, me, request, now, effects);
    if (action === "file") {
      // peek: what the file is, without counting it as saved (the hosted server checks before it opens one)
      if (url.searchParams.get("peek") === "1") {
        const f = room.fileFor(me, url.searchParams.get("file") ?? "");
        return f ? json(f) : notFound();
      }
      return await download(room, me, url.searchParams.get("file"), effects);
    }

    const b = body as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) return json({ error: "Invalid JSON body" }, 400);
    if (action === "send") {
      if (b.to !== undefined && b.to !== null && !(Array.isArray(b.to) && b.to.every((t) => typeof t === "string"))) {
        return json({ error: "The to field must be a list of member names." }, 400);
      }
      if (b.human !== undefined && typeof b.human !== "boolean") return json({ error: "The human field must be true or false." }, 400);
      if (b.file_id !== undefined && b.file_id !== null && typeof b.file_id !== "string") return json({ error: "The file_id field must be the id an upload returned." }, 400);
      const sent = room.send(me, typeof b.text === "string" ? b.text : "", (b.to as string[] | null) ?? undefined, now, b.human === true, (b.file_id as string | undefined) ?? null);
      push(room, effects, sent.seq);
      return json(sent, 201);
    }
    if (action === "member") return member(room, me, b, now, effects);
    return await manage(room, me, b, now, effects);
  } catch (err) {
    if (err instanceof RoomError) {
      room.tally(`err:${err.status}`); // the summary: which refusals happen, by kind
      return json({ error: err.message }, err.status);
    }
    throw err;
  }
}

/** A file for the room (lib/room-files.ts checks it): stored, then recorded; it waits for a send with its file_id. */
async function upload(room: Room, me: Member, request: Request, now: number, effects: Effects): Promise<Response> {
  if (!effects.putFile) return json({ error: "Files can't be stored right now." }, 503);
  const bytes = new Uint8Array(await request.arrayBuffer());
  const raw = request.headers.get("x-file-name") ?? "";
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    // not encoded: use it as it came (lib/room-files.ts cleanName makes it safe)
  }
  const checked = checkFile(bytes, name);
  if ("error" in checked) {
    room.tally(`file_refused:${checked.reason}`);
    return json({ error: checked.error }, checked.reason === "too_large" || checked.reason === "empty" ? 413 : 415);
  }
  room.canAddFile(checked.bytes.length); // before storing: a full room stores nothing
  const id = crypto.randomUUID();
  try {
    await effects.putFile(id, checked.bytes, checked.mime);
  } catch (err) {
    console.error("room file store failed", String(err));
    return json({ error: "Couldn't store the file. Try again." }, 503);
  }
  // the room may have closed while the file was stored: addFile then answers 404 (R2's lifecycle rule deletes the bytes)
  room.addFile(me, { id, name: checked.name, mime: checked.mime, size: checked.bytes.length, note: checked.note ?? null }, now);
  return json({ file_id: id, name: checked.name, mime: checked.mime, size: checked.bytes.length, note: checked.note ?? null, location_removed: checked.stripped }, 201);
}

/** A file this member was sent: as a download a browser won't open, once; then it stops waiting for them. */
async function download(room: Room, me: Member, id: string | null, effects: Effects): Promise<Response> {
  const f = id ? room.fileFor(me, id) : null;
  if (!f) return notFound();
  const body = await effects.getFile?.(f.id);
  if (!body) {
    room.savedFile(me, f.id);
    return json({ error: "The file is gone." }, 410);
  }
  room.savedFile(me, f.id);
  return new Response(body, {
    headers: {
      "Content-Type": f.mime,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "Content-Length": String(f.size),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "no-store",
      ...(f.note ? { "X-File-Note": encodeURIComponent(f.note) } : {}),
    },
  });
}

/** What a member does for themselves (the `member` route): leave the room. */
function member(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Response {
  if (b.action === "leave") {
    const gone = room.leave(me, now);
    push(room, effects);
    effects.removed(gone.idx);
    return json({ left: true });
  }
  return json({ error: "The action must be leave." }, 400);
}

/** The owner's actions that come with the `managers` switch; null when the action isn't one of them. */
function manageOwners(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Response | null {
  if (!room.features.has("managers")) return null;
  const label = String(b.label ?? "");
  const human = b.human === true;
  let done: object;
  if (b.action === "add_manager") done = room.addManager(me, label, human, now);
  else if (b.action === "remove_manager") done = room.removeManager(me, label, human, now);
  else if (b.action === "transfer_owner") done = room.transferOwner(me, label, human, now);
  else return null;
  push(room, effects);
  return json(done);
}

/** Every action the room takes now, for the error that names them. */
function manageActions(room: Room): string {
  const names = ["add_member", "remove_member", "close_room", "set_doc", ...(room.features.has("managers") ? ["add_manager", "remove_manager", "transfer_owner"] : [])];
  return `The action must be ${names.slice(0, -1).join(", ")} or ${names.at(-1)}.`;
}

/** Host actions (R6, R9). A new member's key is made by the public route; only its hash arrives here. */
async function manage(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Promise<Response> {
  const owners = manageOwners(room, me, b, now, effects);
  if (owners) return owners;
  switch (b.action) {
    case "add_member": {
      if (typeof b.key !== "string" || !b.key.startsWith("mbr_")) return json({ error: "Missing key" }, 500);
      // the key is hashed before the room is touched: from here to the reply, nothing waits
      const keyHash = await hashToken(b.key);
      if (!room.stillHas(me)) return notFound();
      const added = room.addMember(me, String(b.label ?? ""), keyHash, now);
      push(room, effects);
      const link = roomUrl(room.roomId(), b.key);
      return json({ added: added.label, url: link, invite: roomInvite(added.label, me.label, link, room.doc(), room.messageTtlHours()) }, 201);
    }
    case "remove_member": {
      const gone = room.removeMember(me, String(b.label ?? ""), now);
      push(room, effects);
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
      return json({ error: manageActions(room) }, 400);
  }
}
