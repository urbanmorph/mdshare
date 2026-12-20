// HTTP for one agent room, inside its Durable Object (worker/agent-room.ts). The public routes
// (src/pages/api/rooms/) check the request and forward it here; this finds the member by key,
// applies the per-member limits and runs the room call. Kept out of the Durable Object class so
// it runs under node --test; what only the Durable Object can do (sockets, deleting its storage)
// is passed in as `effects`.
import { Room, RoomError, CLIENTS, parseDocLink, roomInvite, roomUrl, type BriefRead, type Client, type Member } from "./room.ts";
import { hashToken } from "./tokens.ts";
import { checkRateLimit, rateLimitResponse } from "./rate-limit.ts";
import { checkFile } from "./room-files.ts";
import type { Recorder } from "./room-recorder.ts";
import { within } from "./within.ts";

// Per member, and global: every request for a room reaches its one Durable Object.
const LIMITS = {
  send: { max: 30, windowSec: 60 },
  receive: { max: 60, windowSec: 60 },
  wait: { max: 30, windowSec: 60 },
  status: { max: 60, windowSec: 60 },
  manage: { max: 30, windowSec: 60 },
  member: { max: 30, windowSec: 60 },
  task: { max: 30, windowSec: 60 },
  upload: { max: 20, windowSec: 60 },
  file: { max: 60, windowSec: 60 },
} as const;
type Action = keyof typeof LIMITS;
/** The HTTP method of each room action (the public route checks it too). */
export const METHOD: Record<Action, string> = { send: "POST", receive: "GET", wait: "GET", status: "GET", manage: "POST", member: "POST", task: "POST", upload: "POST", file: "GET" };
/** The actions whose request carries a JSON body. */
const JSON_BODY = new Set<string>(["send", "manage", "member", "task"]);
/** The longest a wait holds the request: under the time apps give one tool call. */
const WAIT_MAX_MS = 40_000;
const KNOWN_CLIENTS = new Set<string>(CLIENTS);

/** What the Durable Object does after a room call: push to live connections, close them, delete the room. */
export type Effects = {
  delivered(seq: number): void;
  removed(idx: number): void;
  closed(): Promise<void>;
  /** Does this share link open a live document? An error to show, or null. (D1, so the Durable Object supplies it.) */
  checkDoc?(url: string): Promise<string | null>;
  /** May this link be the room's brief (lib/room-doc.ts briefLink)? Its ids, or why not. (D1) */
  briefLink?(url: unknown): Promise<{ url: string; doc_id: string; link_id: string } | { error: string }>;
  /** The brief's state now (lib/room-doc.ts briefState): no content. (D1) */
  briefState?(docId: string, linkId: string): Promise<BriefRead>;
  /** The longest each read of the brief may take in set_brief and accept_brief (default 10 seconds). */
  briefWaitMs?: number;
  /**
   * Resolves when a message is delivered to this member, or after ms, with how long it waited; or with
   * null when the room was closed or the member removed meanwhile. (Durable Object only.)
   */
  waitFor?(idx: number, ms: number): Promise<number | null>;
  /** Stores a file's bytes (R2), under the room. (Durable Object only.) */
  putFile?(id: string, bytes: Uint8Array, mime: string): Promise<void>;
  /** A stored file's bytes, or null if it's gone. (Durable Object only.) */
  getFile?(id: string): Promise<BodyInit | null>;
  /** The recording's saver and its documents (lib/room-recorder.ts). (Durable Object only.) */
  recorder?: Pick<Recorder, "flush" | "createPart" | "deleteParts">;
  /** The longest a stop or a close waits for its last save (default 5 seconds). */
  saveWaitMs?: number;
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
      const b = (await request.json()) as { room_id: string; ttl_ms: number; doc_url?: string | null; name?: string | null; members: { label: string; key_hash: string }[] };
      room.create(b.room_id, b.members.map((m) => ({ label: m.label, keyHash: m.key_hash })), b.ttl_ms, now, b.doc_url ?? null, b.name ?? null);
      return json({ status: "created" }, 201);
    }
    // The invite page (src/pages/r/[id].astro): does this link open this room? Only yes or no. It
    // records nothing (no usage count, no app, no last-seen), so opening an invite never looks like
    // the agent arrived. Not in METHOD, so the public route never forwards it.
    if (action === "check" && request.method === "GET") {
      // a room that is recording says so, so the invite page can tell the person before they join
      return (await memberOf(room, request.headers.get("x-room-key"))) ? json({ opens: true, ...(room.recordingNow() ? { recording: true } : {}) }) : notFound();
    }
    if (!(action in LIMITS) || METHOD[action as Action] !== request.method) return notFound();
    // the member route exists only once a feature that uses it is switched on (lib/room-features.ts)
    if (action === "member" && !["managers", "recording", "brief", "away"].some((f) => room.features.has(f as "brief"))) return notFound();
    if (action === "task" && !room.features.has("tasks")) return notFound();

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
      return await download(room, me, url.searchParams.get("file"), effects, now);
    }

    const b = body as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) return json({ error: "Invalid JSON body" }, 400);
    if (action === "send") return sendMessage(room, me, b, now, effects);
    if (action === "task") return task(room, me, b, now, effects);
    if (action === "member") {
      // only accepting the brief waits (on its hash now); every other member action runs with nothing waited
      return room.features.has("brief") && b.action === "accept_brief" ? await acceptBrief(room, me, b, now, effects) : member(room, me, b, now, effects);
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
  const checked = checkFile(bytes, name, { audio: room.features.has("audio") });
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
  // the room may have closed, or the member been removed, while the file was stored (R2's lifecycle rule deletes the bytes)
  if (!room.stillHas(me)) return notFound();
  room.addFile(me, { id, name: checked.name, mime: checked.mime, size: checked.bytes.length, note: checked.note ?? null }, now);
  // what was removed: a photo's location data; an MP3's tags, and an incomplete last frame (only an MP3's reply has those two)
  const audio = checked.kind === "audio";
  const removed = audio ? { tags_removed: checked.stripped, incomplete_end_removed: checked.cut === true } : {};
  return json({ file_id: id, name: checked.name, mime: checked.mime, size: checked.bytes.length, note: checked.note ?? null, location_removed: !audio && checked.stripped, ...removed }, 201);
}

/** A file this member was sent: as a download a browser won't open. It counts as saved the first time,
 *  and can be fetched again until it's deleted (an hour after everyone saved it, or its lifetime's end). */
async function download(room: Room, me: Member, id: string | null, effects: Effects, now: number): Promise<Response> {
  const f = id ? room.fileFor(me, id) : null;
  if (!f) return notFound();
  const body = await effects.getFile?.(f.id);
  if (!body) {
    room.savedFile(me, f.id, now);
    return json({ error: "The file is gone." }, 410);
  }
  room.savedFile(me, f.id, now);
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

/** The names in an error that lists what an action may be. */
const oneOf = (names: string[]) => `The action must be ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ` : ""}${names.at(-1)}.`;

/** A message to the room. With the `tasks` switch, `result_for` makes it a task's result. */
function sendMessage(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Response {
  if (b.to !== undefined && b.to !== null && !(Array.isArray(b.to) && b.to.every((t) => typeof t === "string"))) {
    return json({ error: "The to field must be a list of member names." }, 400);
  }
  if (b.human !== undefined && typeof b.human !== "boolean") return json({ error: "The human field must be true or false." }, 400);
  if (b.file_id !== undefined && b.file_id !== null && typeof b.file_id !== "string") return json({ error: "The file_id field must be the id an upload returned." }, 400);
  // the switch off: not read at all, so the message goes as it always has
  const resultFor = room.features.has("tasks") && b.result_for !== undefined && b.result_for !== null ? b.result_for : null;
  if (resultFor !== null && !(Number.isSafeInteger(resultFor) && (resultFor as number) > 0)) return json({ error: "The result_for field must be a task's number." }, 400);
  const sent = room.send(me, typeof b.text === "string" ? b.text : "", (b.to as string[] | null) ?? undefined, now, b.human === true, (b.file_id as string | undefined) ?? null, resultFor as number | null);
  push(room, effects, sent.seq);
  return json(sent, 201);
}

const TASK_ACTIONS = ["post", "claim", "release", "cancel", "take_back"];

/** The `task` route (the `tasks` switch): any member posts, claims, releases, cancels or takes back a task. Nothing waits. */
function task(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Response {
  const human = b.human === true;
  const number = b.number;
  let done: object;
  if (b.action === "post") {
    if (b.text !== undefined && typeof b.text !== "string") return json({ error: "The text field must be the task's text." }, 400);
    if (b.role !== undefined && b.role !== null && typeof b.role !== "string") return json({ error: "The role field must be a role's name." }, 400);
    const posted = room.postTask(me, b.text, b.role, b.claim_minutes, human, now);
    push(room, effects);
    return json(posted, 201);
  }
  if (b.action === "claim") done = room.claimTask(me, number, human, now);
  else if (b.action === "release") done = room.releaseTask(me, number, now);
  else if (b.action === "cancel") done = room.cancelTask(me, number, now);
  else if (b.action === "take_back") done = room.takeBackTask(me, number, human, now);
  else return json({ error: oneOf(TASK_ACTIONS) }, 400);
  push(room, effects);
  return json(done);
}

/** What a member does for themselves (the `member` route): leave the room, agree to be recorded or stop, set their status. */
function member(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Response {
  const managers = room.features.has("managers");
  const recording = room.features.has("recording");
  const away = room.features.has("away");
  if (away && b.action === "set_status") {
    const done = room.setStatus(me, b.status, b.until, b.minutes, b.human === true, now);
    push(room, effects);
    return json(done);
  }
  if (managers && b.action === "leave") {
    const gone = room.leave(me, now);
    push(room, effects);
    effects.removed(gone.idx);
    return json({ left: true });
  }
  if (recording && (b.action === "agree_recording" || b.action === "withdraw_recording")) {
    const done = b.action === "agree_recording" ? { ...room.agreeRecording(me, b.human === true, now), transcript: room.currentPart() } : room.withdrawRecording(me, now);
    push(room, effects);
    return json(done);
  }
  return json({ error: oneOf([...(managers ? ["leave"] : []), ...(recording ? ["agree_recording", "withdraw_recording"] : []), ...(room.features.has("brief") ? ["accept_brief"] : []), ...(away ? ["set_status"] : [])]) }, 400);
}

/** The longest each read of the brief may take in set_brief and accept_brief: over it, the call answers 503. */
const BRIEF_WAIT_MS = 10_000;

/** The error's kind only: a message could carry a document's text or a key. */
const failed = (what: string, err: unknown) => console.error(`room ${what} failed`, { error: err instanceof Error ? err.name : typeof err });

/**
 * accept_brief (the `brief` switch): this member's person accepted the brief with this hash. It needs
 * the brief's hash as it is now, so it reads it first. That read goes through briefChecked like the
 * check after a call, so the stored hash is the live one and the next reply says accepted.
 */
async function acceptBrief(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Promise<Response> {
  const hash = b.hash;
  if (typeof hash !== "string" || !hash) return json({ error: "Pass the brief's content_hash (from read_document) as hash." }, 400);
  const human = b.human === true;
  const at = room.briefAcceptStart(human, now); // the person's approval and a brief: refused before any read
  let read: BriefRead;
  try {
    if (!effects.briefState) throw new Error("no database");
    read = await within(effects.briefWaitMs ?? BRIEF_WAIT_MS, effects.briefState(at.doc_id, at.link_id));
  } catch (err) {
    failed("brief read", err); // failed, or took too long: tried again a minute later
    // the room may have closed during the read: `exists` is remembered, so ask the storage (stillHas)
    if (!room.stillHas(me)) return notFound();
    room.briefCheckFailed(at, now);
    return json({ error: "Couldn't read the brief just now. Try again." }, 503);
  }
  // other requests ran during the read (a close, a removal, a new brief): look again
  if (!room.stillHas(me)) return notFound();
  room.briefChecked(read, at.doc_id, at.link_id, now);
  push(room, effects);
  return json(room.acceptBrief(me, hash, human, now));
}

/** One last save before a stop or a close: it waits for the saver, but never long. */
async function saveNow(effects: Effects, now: number): Promise<void> {
  if (!effects.recorder) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([effects.recorder.flush(now, true), new Promise<void>((done) => (timer = setTimeout(done, effects.saveWaitMs ?? 5000)))]);
  clearTimeout(timer);
}

/** The recording actions (the `recording` switch); null when the action isn't one of them. */
const RECORDING_ACTIONS = new Set<unknown>(["start_recording", "stop_recording", "delete_recording"]);

async function manageRecording(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Promise<Response> {
  const human = b.human === true;
  if (b.action === "start_recording") {
    const { gen, plan } = room.startRecording(me, human, now);
    let url: string | null = null;
    try {
      if (!effects.recorder) throw new Error("no recorder");
      const stored = await effects.recorder.createPart(plan);
      // the room may have closed, or its owner changed, while the document was made: look again
      url = room.startDone(gen, me, stored, now);
    } catch (err) {
      console.error("room recording: start failed", { error: err instanceof Error ? err.name : typeof err });
      room.startFailed(gen);
      return json({ error: "Couldn't start the recording. Try again." }, 503);
    }
    if (!url) return json({ error: "The recording didn't start: the room changed meanwhile. Check room_status." }, 409);
    push(room, effects);
    return json({ recording: true, transcript: url, expires_at: plan.expires_at }, 201);
  }
  if (b.action === "stop_recording") {
    const gen = room.beginStop(me, human, now);
    await saveNow(effects, now);
    // it may have ended by itself, and a new one started, while the save ran
    const stopped = room.endStop(gen, me, now);
    if (room.recGen() !== null) push(room, effects);
    return stopped ? json({ recording: false, stopped: room.stoppedText(me.label) }) : json({ error: "That recording had already ended. Check room_status." }, 409);
  }
  if (b.action === "delete_recording") {
    const ids = room.beginDelete(me, human, now);
    try {
      if (!effects.recorder) throw new Error("no recorder");
      await effects.recorder.deleteParts(ids);
    } catch (err) {
      console.error("room recording: delete failed", { error: err instanceof Error ? err.name : typeof err });
      room.deleteFailed();
      return json({ error: "Couldn't delete the transcript. Try again." }, 503);
    }
    return json({ deleted: room.deleteDone(ids) });
  }
  return json({ error: manageActions(room) }, 400);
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
  return oneOf([
    "add_member", "remove_member", "close_room", "set_doc",
    ...(room.features.has("managers") ? ["add_manager", "remove_manager", "transfer_owner"] : []),
    ...(room.features.has("recording") ? ["start_recording", "stop_recording", "delete_recording"] : []),
    ...(room.features.has("brief") ? ["set_brief"] : []),
    ...(room.features.has("tasks") ? ["set_roles"] : []),
    ...(room.features.has("names") ? ["set_name"] : []),
  ]);
}

/**
 * set_brief (the `brief` switch): the owner or a manager gives the room a brief, a comment or view link
 * to a document of at most 20 KB; an empty brief_url clears it. The role is checked before the lookup,
 * so nobody else can make the room query the database; after the lookup the member is looked up again,
 * and setBrief checks the role again.
 */
async function setBrief(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Promise<Response> {
  room.requireCreator(me);
  if (b.brief_url === null || b.brief_url === "") {
    const done = room.setBrief(me, null, now);
    push(room, effects);
    return json(done);
  }
  let found: Awaited<ReturnType<NonNullable<Effects["briefLink"]>>>;
  let read: BriefRead;
  try {
    if (!effects.briefLink || !effects.briefState) throw new Error("no database");
    const limit = effects.briefWaitMs ?? BRIEF_WAIT_MS;
    found = await within(limit, effects.briefLink(b.brief_url));
    if ("error" in found) return json({ error: found.error }, 400);
    read = await within(limit, effects.briefState(found.doc_id, found.link_id));
  } catch (err) {
    failed("brief lookup", err);
    return json({ error: "Couldn't check that link just now. Try again." }, 503);
  }
  if (read.state === "too_large") return json({ error: "That document is over 20 KB. A brief is at most 20 KB (about 4 pages): keep decisions and notes in the room's document." }, 400);
  if (read.state === "gone") return json({ error: `That document can't be the brief: ${read.why ?? "it can't be read"}.` }, 400);
  // other requests ran while we waited (a close_room may have wiped the room, the caller may be gone): look again
  if (!room.stillHas(me)) return notFound();
  const done = room.setBrief(me, { ...found, ...read }, now);
  push(room, effects);
  return json(done);
}

/** Host actions (R6, R9). A new member's key is made by the public route; only its hash arrives here. */
async function manage(room: Room, me: Member, b: Record<string, unknown>, now: number, effects: Effects): Promise<Response> {
  const owners = manageOwners(room, me, b, now, effects);
  if (owners) return owners;
  // only a recording action waits here: every other action still runs with nothing waited since the member lookup
  if (room.features.has("recording") && RECORDING_ACTIONS.has(b.action)) return manageRecording(room, me, b, now, effects);
  // the switch turned off after a room recorded: its owner can still delete the transcript, which would
  // otherwise stay until it expires. A room with no transcript has no such action, as before
  if (b.action === "delete_recording" && room.hasTranscript()) return manageRecording(room, me, b, now, effects);
  if (room.features.has("brief") && b.action === "set_brief") return setBrief(room, me, b, now, effects);
  if (room.features.has("tasks") && b.action === "set_roles") {
    const done = room.setRoles(me, b.roles, b.human === true, now);
    push(room, effects);
    return json(done);
  }
  if (room.features.has("names") && b.action === "set_name") {
    const done = room.setName(me, b.name, b.human === true, now);
    push(room, effects);
    return json(done);
  }
  switch (b.action) {
    case "add_member": {
      if (typeof b.key !== "string" || !b.key.startsWith("mbr_")) return json({ error: "Missing key" }, 500);
      // the key is hashed before the room is touched: from here to the reply, nothing waits
      const keyHash = await hashToken(b.key);
      if (!room.stillHas(me)) return notFound();
      const added = room.addMember(me, String(b.label ?? ""), keyHash, now);
      push(room, effects);
      const link = roomUrl(room.roomId(), b.key);
      return json({ added: added.label, url: link, invite: roomInvite(added.label, me.label, link, room.doc(), room.messageTtlHours(), room.recordingNow(), room.name()) }, 201);
    }
    case "remove_member": {
      const gone = room.removeMember(me, String(b.label ?? ""), now);
      push(room, effects);
      effects.removed(gone.idx);
      return json({ removed: gone.label });
    }
    case "close_room": {
      room.close(me);
      // a room that records writes its last line and saves once more; the close never waits long for it
      const transcript = room.features.has("recording") ? room.transcript() : [];
      const openTasks = room.features.has("tasks") ? { open_tasks: room.openTaskCount() } : {};
      if (room.closeRecording(now)) await saveNow(effects, now);
      await effects.closed();
      return json({ closed: true, ...(transcript.length ? { transcript } : {}), ...openTasks });
    }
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
