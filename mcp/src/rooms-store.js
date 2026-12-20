// The agent rooms saved on this machine (~/.mdshare-mcp/rooms.json): links, the room log, accepted
// briefs, the clean-up of ended rooms, and the room API call that marks a room ended.

import { readFile, writeFile, mkdir, rename, appendFile, rm, stat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ROOM_NOT_FOUND, ID_SHAPE, MEMBER_KEY } from "./room-format.js";
import { callApi, mcpClient, roomFeatures, seg } from "./core.js";
import { storeDir, readList, writeJson, updateList } from "./store.js";

const roomsPath = () => join(storeDir(), "rooms.json");
/** N3: a room's messages, kept only on this machine (one JSON line each). MDSHARE_ROOM_LOG=0 turns it off. */
export const roomLogPath = (id) => join(storeDir(), "rooms", `${id}.jsonl`);
/** The text of a room's brief that this user accepted, with its hash (the `brief` switch), kept so a new session has it. */
const roomBriefPath = (id) => join(storeDir(), "rooms", `${id}.brief.md`);

const roomLogOn = () => process.env.MDSHARE_ROOM_LOG !== "0";
/** Where this machine keeps a room's messages, or null when the log is off. */
export const roomLogFile = (id) => (roomLogOn() ? roomLogPath(id) : null);
/** The newest `last` entries of a room's log on this machine, oldest first; null when there is no log. */
export async function readRoomLog(id, last = 50) {
  const text = await readFile(roomLogPath(id), "utf-8").catch(() => null);
  if (text === null) return null;
  const entries = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // a line cut short by a crash: skip it
    }
  }
  return entries.slice(-last);
}

// ---------- Agent rooms ----------
// The member's own link is kept in ~/.mdshare-mcp/rooms.json with the cursor of their last receive.


const ROOM_PATH = new RegExp(`^/r/(${ID_SHAPE})$`);

/** An agent room link as { id, key }; null if it isn't one. */
export function parseRoomLink(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const id = u.pathname.match(ROOM_PATH)?.[1];
  const key = u.searchParams.get("key");
  return u.protocol === "https:" && u.hostname === "agents.mdshare.live" && id && MEMBER_KEY.test(key || "") ? { id, key } : null;
}

// Saved rooms: one record per member (room id + that member's key), so two agents on one machine in
// the same room each keep theirs. The agent that joined (create_room, join_room: `joined`) is what the
// room id means; a link only used (listen with a link, a call with a full link) never takes that over.
const keyOf = (r) => parseRoomLink(r.url)?.key;
const sameMember = (a, b) => a.id === b.id && keyOf(a) === keyOf(b);

/** The room a tool names (a saved room id, or a full room link), with its saved record if any. */
export async function resolveRoom(room) {
  const saved = await readList(roomsPath());
  const fromLink = parseRoomLink(room);
  if (fromLink) return { ...fromLink, record: saved.find((r) => r.id === fromLink.id && keyOf(r) === fromLink.key) || null };
  const members = saved.filter((r) => r.id === room);
  // the joined one (records saved before 1.8.5 have no flag: they were all joined)
  const record = members.find((r) => r.joined !== false) ?? members[0];
  if (!record) throw new Error(`No saved room "${room}". Call join_room with your room link first, or pass the whole link.`);
  return { ...parseRoomLink(record.url), record };
}

/** How to name this member's room in a hint: the id when it means this member here, else the full link. */
async function roomRef(room) {
  const byId = await resolveRoom(room.id).catch(() => null);
  return byId?.key === room.key ? room.id : `https://agents.mdshare.live/r/${room.id}?key=${room.key}`;
}

/** N3: appends messages to the room's log on this machine, each once (by seq for received ones). */
export async function logRoom(record, entries) {
  if (!roomLogOn() || !entries.length) return record;
  // the saved position, not only the caller's copy: another call or process may have logged further
  const stored = (await readList(roomsPath())).find((r) => sameMember(r, record))?.logged ?? 0;
  const base = Math.max(record.logged ?? 0, stored);
  const fresh = entries.filter((e) => e.dir === "out" || e.seq > base);
  if (!fresh.length) return base === (record.logged ?? 0) ? record : { ...record, logged: base };
  await mkdir(join(storeDir(), "rooms"), { recursive: true, mode: 0o700 });
  // "as": which member's line this is, should two members of the room log on this machine
  await appendFile(roomLogPath(record.id), fresh.map((e) => JSON.stringify({ as: record.label, ...e }) + "\n").join(""), { mode: 0o600 });
  const top = Math.max(base, ...fresh.filter((e) => e.dir === "in").map((e) => e.seq));
  if (top > stored) await updateRoomLogged(record, top);
  return top === (record.logged ?? 0) ? record : { ...record, logged: top };
}

/**
 * L4: each room saved on this machine, and whether the server still has it: "open", "gone" (every
 * member's link here gets 404) or "unknown" (couldn't ask). Asks with each member's own link; never
 * returns a key.
 */
export async function savedRooms() {
  const saved = await readList(roomsPath());
  const out = [];
  for (const id of [...new Set(saved.map((r) => r.id))]) {
    const members = saved.filter((r) => r.id === id);
    const states = [];
    for (const m of members) {
      const key = keyOf(m);
      if (!key) continue;
      states.push(await roomApi(`/api/rooms/${seg(id)}/status?key=${seg(key)}`).then(
        () => "open",
        (e) => (e.message === ROOM_NOT_FOUND ? "gone" : "unknown")
      ));
    }
    const state = states.includes("open") ? "open" : states.length && states.every((x) => x === "gone") ? "gone" : "unknown";
    const logBytes = await stat(roomLogPath(id)).then((st) => st.size, () => null);
    out.push({ id, labels: members.map((m) => m.label).filter(Boolean), state, log_bytes: logBytes });
  }
  // the checks above mark a gone room ended: read the records again for the dates
  const records = await readList(roomsPath());
  for (const room of out) {
    const ends = records.filter((r) => r.id === room.id).map(endedAt);
    room.ended_at = ends.length && ends.every((t) => t !== null) ? new Date(Math.max(...ends)).toISOString() : null;
  }
  return out;
}

/** Forgets rooms on this machine: their saved links and their logs. */
export async function forgetRooms(ids) {
  if (!ids.length) return;
  await updateList(roomsPath(), (saved) => (saved.some((r) => ids.includes(r.id)) ? saved.filter((r) => !ids.includes(r.id)) : null));
  for (const id of ids) await forgetRoomFiles(id);
}

/** A room's log and accepted brief on this machine. Never its saved files (rooms/<id>/files): those are the user's. */
async function forgetRoomFiles(id) {
  await rm(roomLogPath(id), { force: true });
  await rm(roomBriefPath(id), { force: true });
}

// ---------- Ended rooms: clean-up (rooms spec, "Local logs: clean-up on start") ----------
// A saved room is marked ended (ended_at) when one of this member's own calls learns it: a room-level
// "not found" (roomApi), or the live connection closing because the room is gone. It is never checked
// every day: a status call counts the member as present to the others, counts as a call, and keeps the
// room alive on the server (a quiet room is deleted 14 days at most after anyone was last seen). So a
// room unused here for 30 days gets one status call, and the next only 30 days after that (checked_at):
// a room alive only because of our check is gone by then. 90 days after a room ended, its saved link,
// log and brief are deleted; a log left with no record (close, leave) goes 90 days after it last changed.

const DAY_MS = 86400_000;
const UNUSED_DAYS = 30;
const KEEP_ENDED_DAYS = 90;
const cleanupPath = () => join(storeDir(), "rooms-cleanup.json");

/** When a saved room ended, in ms; null if it hasn't (or its date can't be read). */
const endedAt = (r) => {
  const t = Date.parse(r.ended_at ?? "");
  return Number.isNaN(t) ? null : t;
};

/** The day a saved room's link and log are deleted here: 90 days after it ended. */
export const forgetAfter = (endedMs) => new Date(endedMs + KEEP_ENDED_DAYS * DAY_MS);

/** Marks a member's saved room ended (`member`: id and key, or a saved record), unless it already is. */
export async function markRoomEnded(member, now = Date.now()) {
  const key = member.key ?? keyOf(member);
  await updateList(roomsPath(), (saved) => {
    const r = saved.find((x) => x.id === member.id && keyOf(x) === key);
    if (!r || endedAt(r) !== null) return null;
    r.ended_at = new Date(now).toISOString();
    return saved;
  });
}

/** A room that answered this member is not ended: clears a mark an earlier "not found" left (one can be
 *  wrong: a session pointed at another server asks one that never had the room). Writes only if marked. */
export async function markRoomOpen(member) {
  const key = member.key ?? keyOf(member);
  await updateList(roomsPath(), (saved) => {
    const r = saved.find((x) => x.id === member.id && keyOf(x) === key);
    if (!r || r.ended_at === undefined) return null;
    delete r.ended_at;
    return saved;
  });
}

/** The latest of when this member joined, when the room's log here last changed, and when the clean-up last
 *  asked about it. */
async function lastTouched(r) {
  const at = (iso) => Date.parse(iso ?? "") || 0;
  const logged = await stat(roomLogPath(r.id)).then((st) => st.mtimeMs, () => 0);
  return Math.max(at(r.joined_at), at(r.checked_at), logged);
}

/** Notes that the clean-up asked about this member's room and the server answered. */
async function markChecked(member, now) {
  await updateList(roomsPath(), (saved) => {
    const r = saved.find((x) => sameMember(x, member));
    if (!r) return null;
    r.checked_at = new Date(now).toISOString();
    return saved;
  });
}

/** A room's log or brief in rooms/ (never its files folder, never any other name), by room id. */
const ROOM_FILE = new RegExp(`^(${ID_SHAPE})\\.(?:jsonl|brief\\.md)$`);

/** Logs and briefs of rooms with no saved record left (closed, left), 90 days after they last changed. */
async function forgetOrphanFiles(now) {
  const dir = join(storeDir(), "rooms");
  const ids = new Set((await readList(roomsPath())).map((r) => r.id));
  for (const f of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const id = f.isFile() && ROOM_FILE.exec(f.name)?.[1];
    if (!id || ids.has(id)) continue;
    const path = join(dir, f.name);
    const changed = await stat(path).then((st) => st.mtimeMs, () => now);
    if (now - changed >= KEEP_ENDED_DAYS * DAY_MS) await rm(path, { force: true });
  }
}

/** Whether rooms/ holds anything (a log left by a closed room, say). */
const hasRoomFiles = () => readdir(join(storeDir(), "rooms")).then((names) => names.length > 0, () => false);

/**
 * At most once a day: asks once about each saved room unused (and not asked about) here for 30 days (a
 * "not found" marks it ended), then forgets each member's record 90 days after its room ended, and the
 * room's log and brief once no record of it is left; then the orphan logs. Does nothing, and writes
 * nothing, when no room is saved and rooms/ is empty.
 */
export async function cleanupRooms(now = Date.now()) {
  const saved = await readList(roomsPath());
  if (!saved.length && !(await hasRoomFiles())) return;
  // a missing or damaged file counts as never run
  const last = await readFile(cleanupPath(), "utf-8").then((t) => Date.parse(JSON.parse(t).last_run)).catch(() => NaN);
  if (last <= now && now - last < DAY_MS) return;
  await writeJson(cleanupPath(), { last_run: new Date(now).toISOString() });

  for (const r of saved) {
    const key = keyOf(r);
    if (!key || endedAt(r) !== null || now - (await lastTouched(r)) < UNUSED_DAYS * DAY_MS) continue;
    // an answer counts as asked; a "not found" marks it ended (roomApi); no answer: ask again tomorrow
    await roomApi(`/api/rooms/${seg(r.id)}/status?key=${seg(key)}`, {}, now).then(
      () => markChecked(r, now),
      () => {},
    );
  }

  let emptied = [];
  await updateList(roomsPath(), (list) => {
    const old = list.filter((r) => endedAt(r) !== null && now - endedAt(r) >= KEEP_ENDED_DAYS * DAY_MS);
    if (!old.length) return null;
    const rest = list.filter((r) => !old.includes(r));
    emptied = [...new Set(old.map((r) => r.id))].filter((id) => !rest.some((r) => r.id === id));
    return rest;
  });
  for (const id of emptied) await forgetRoomFiles(id);
  await forgetOrphanFiles(now);
}

/** Starts the clean-up without waiting for it. It never fails and never says anything (nothing with a key). */
export function cleanupSoon(now = Date.now()) {
  cleanupRooms(now).catch(() => {});
}

/** Moves a member's saved log position forward (never back), merged into their current record. */
export async function updateRoomLogged(record, logged) {
  await updateList(roomsPath(), (saved) => {
    const r = saved.find((x) => sameMember(x, record));
    if (!r || (r.logged ?? 0) >= logged) return null;
    return saved.map((x) => (sameMember(x, record) ? { ...x, logged } : x));
  });
}

/** The saved record for a room, saving it first if it was used by its full link (not as the joined one). */
async function knownRoom(room, given, members) {
  if (room.record) return room.record;
  const record = { id: room.id, label: members?.find((m) => m.you)?.label, url: given, joined_at: new Date().toISOString(), joined: false };
  await saveRoom(record);
  return record;
}

/**
 * Saves this member's record for a room: replaces only the same member's (same key), never another's.
 * A joined record also replaces an earlier joined one with the same name: a re-invite's new link.
 */
export async function saveRoom(record) {
  const reinvited = (r) => record.joined !== false && r.joined !== false && r.id === record.id && r.label !== undefined && r.label === record.label;
  // in place, so the order (and with it which member the room id means) never changes on a re-save
  await updateList(roomsPath(), (saved) => {
    const at = saved.findIndex((r) => sameMember(r, record) || reinvited(r));
    const rest = saved.filter((r, i) => i === at || !(sameMember(r, record) || reinvited(r)));
    return at < 0 ? [...saved, record] : rest.map((r) => (r === saved[at] ? record : r));
  });
}

/**
 * Keeps this machine's saved rooms in step with a room's name (the `names` switch): every member's record
 * of it here. A name is the room's, not a member's. Writes only when it changed.
 */
async function rememberName(id, name) {
  if (!roomFeatures().has("names")) return;
  const next = typeof name === "string" && name ? name : undefined;
  await updateList(roomsPath(), (saved) => {
    if (!saved.some((r) => r.id === id && r.name !== next)) return null;
    return saved.map((r) => (r.id === id ? (({ name: _old, ...rest }) => (next ? { ...rest, name: next } : rest))(r) : r)); // eslint-disable-line no-unused-vars
  });
}

/** Drops a closed room from this machine's saved rooms: every member's record of it. */
const forgetRoom = (id) => updateList(roomsPath(), (saved) => saved.filter((r) => r.id !== id));
/** Drops one member's record of a room (they left it). Another agent on this machine may be a member too, and keeps its own. */
const forgetMember = (room) => updateList(roomsPath(), (saved) => saved.filter((r) => !(r.id === room.id && keyOf(r) === room.key)));

/** Room calls whose "not found" means this member's link no longer opens the room. A file's "not found"
 *  means only that the file isn't waiting for them, so it never counts. */
const ROOM_LEVEL = new Set(["receive", "send", "status", "manage", "upload"]);

/** A room API call: the data, or an Error with the server's message (which never holds the key).
 *  A room-level "not found" marks the saved room ended (`now`: when, for tests). */
export async function roomApi(path, init = {}, now = Date.now()) {
  const { status, data } = await callApi(path, { ...init, headers: { ...(init.headers || {}), "x-room-client": mcpClient } });
  const m = /^\/api\/rooms\/([^/?]+)\/([a-z_]+)\?key=([^&]+)/.exec(path);
  const member = m && ROOM_LEVEL.has(m[2]) ? { id: decodeURIComponent(m[1]), key: decodeURIComponent(m[3]) } : null;
  if (status === 404) {
    if (member) await markRoomEnded(member, now).catch(() => {});
    throw new Error(ROOM_NOT_FOUND);
  }
  if (status < 200 || status >= 300) throw new Error(data?.error || `mdshare answered ${status}`);
  if (member) await markRoomOpen(member).catch(() => {}); // it answered: any earlier "ended" mark was wrong
  return data;
}

const BRIEF_HEAD = /^<!-- mdshare brief, accepted version ([^ ]+) -->\n/;

/** Keeps the accepted text of a room's brief on this machine (0600), replacing the version before. */
async function keepAcceptedBrief(roomId, hash, text) {
  await mkdir(join(storeDir(), "rooms"), { recursive: true, mode: 0o700 });
  const path = roomBriefPath(roomId);
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `<!-- mdshare brief, accepted version ${hash} -->\n${text}`, { mode: 0o600 });
  await rename(tmp, path);
}

/** The accepted text kept for a room, and its hash; null when there is none or it can't be read. */
async function readAcceptedBrief(roomId) {
  const saved = await readFile(roomBriefPath(roomId), "utf-8").catch(() => null);
  const m = saved && BRIEF_HEAD.exec(saved);
  return m ? { hash: m[1], text: saved.slice(m[0].length) } : null;
}

// for the other modules of this package (core.js re-exports only what it exported before)
export { roomsPath, roomLogOn, roomRef, knownRoom, rememberName, forgetRoom, forgetMember, keepAcceptedBrief, readAcceptedBrief };
