// Spec Part A, "Counts only": a room's anonymous summary counts what it did with its brief and its tasks,
// as it counts recordings: numbers only, never text, names, role names or links. A room that never used a
// feature has no new key, and with every switch off the summary is exactly what it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, type BriefFound, type Member } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { roomFeatures, NO_FEATURES, ALL_FEATURES, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;
const DAY = 86400_000;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Who = "Asha" | "Ravi" | "Meera";

let rooms = 0;
async function newRoom(features: RoomFeatures) {
  const room = new Room(sqlite(new DatabaseSync(":memory:")), features);
  const id = `cnt${++rooms}`;
  const keys: Record<Who, string> = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const effects: Effects = { delivered() {}, removed() {}, closed: async () => {} };
  await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 7 * DAY, members }) }), T0, effects);
  const call = async (action: string, who: Who, body?: unknown, now = T0) => {
    const res = await roomRequest(room, id, new Request(`https://room/${action}`, { method: body === undefined ? "GET" : "POST", headers: { "x-room-key": keys[who] }, body: body === undefined ? undefined : JSON.stringify(body) }), now, effects);
    return { status: res.status, data: (await res.json()) as Json };
  };
  const member = async (who: Who) => room.member(await hashToken(keys[who])) as Member;
  return { room, call, member };
}

const read = (hash: string) => ({ state: "ok" as const, hash, bytes: 100, expires_at: null });
const BRIEF: BriefFound = { url: "https://mdshare.live/d/brief01x?key=cmt_" + "c".repeat(32), doc_id: "brief01x", link_id: "L1", ...read("h1") };

/** The summary as written to the database (its JSON), without the parts that change with time. */
const written = (room: Room, now: number) => JSON.stringify({ ...room.summary(now, null), id: "", lifetime_hours: 0 });

test("a room that used its brief counts sets, acceptances, changes announced and times it went unreadable: numbers only", async () => {
  const { room, member } = await newRoom(roomFeatures("managers,brief"));
  const [asha, ravi, meera] = [await member("Asha"), await member("Ravi"), await member("Meera")];
  room.setBrief(asha, BRIEF, T0);
  room.acceptBrief(ravi, "h1", true, T0 + 1);
  room.acceptBrief(ravi, "h1", true, T0 + 2); // the same acceptance again counts once
  room.acceptBrief(meera, "h1", true, T0 + 3);
  room.briefChecked(read("h2"), "brief01x", "L1", T0 + 20 * MIN); // changed: announced
  room.briefChecked(read("h3"), "brief01x", "L1", T0 + 40 * MIN); // changed again within the hour: not announced
  room.briefChecked({ state: "gone", why: "it was deleted", hash: null, bytes: 0, expires_at: null }, "brief01x", "L1", T0 + 60 * MIN);
  room.setBrief(asha, { ...BRIEF, ...read("h9") }, T0 + 70 * MIN);
  room.setBrief(asha, null, T0 + 80 * MIN); // removing it is not a set
  const s = room.summary(T0 + DAY, null) as Json;
  assert.deepEqual(s.brief, { set: 2, accepted: 2, changed: 1, unreadable: 1 });
  assert.equal(s.tasks, undefined);
  assert.doesNotMatch(JSON.stringify(s), /brief01x|cmt_|h1|Asha|Ravi/, "no link, hash or name");
});

test("a room that used tasks counts posts, claims, results, releases, claims that ran out, expiries, cancels and role changes: numbers only", async () => {
  const { room, call } = await newRoom(roomFeatures("managers,tasks"));
  const task = (who: Who, body: Json, now = T0) => call("task", who, body, now);
  assert.equal((await call("manage", "Asha", { action: "set_roles", roles: { "secret-reviewers": ["Ravi"] }, human: true })).status, 200);
  await task("Asha", { action: "post", text: "Check rows 1 to 40", role: "secret-reviewers" }); // #1
  await task("Asha", { action: "post", text: "Draft the reply" }); // #2
  await task("Asha", { action: "post", text: "Nobody takes this" }); // #3
  await task("Asha", { action: "post", text: "Cancelled" }); // #4
  await task("Ravi", { action: "claim", number: 1, human: true });
  assert.equal((await call("send", "Ravi", { text: "All 40 match.", human: true, result_for: 1 })).status, 201);
  await task("Meera", { action: "claim", number: 2, human: true });
  await task("Meera", { action: "release", number: 2 });
  await task("Meera", { action: "claim", number: 2, human: true }, T0 + MIN);
  await task("Asha", { action: "cancel", number: 4 }, T0 + MIN);
  await call("status", "Asha", undefined, T0 + 2 * 60 * MIN); // Meera's claim ran out
  await call("status", "Asha", undefined, T0 + 8 * DAY); // #2 and #3 expired unclaimed
  const s = room.summary(T0 + 8 * DAY, null) as Json;
  assert.deepEqual(s.tasks, { roles_set: 1, posted: 4, claimed: 3, results: 1, released: 1, ran_out: 1, expired: 2, cancelled: 1 });
  assert.equal(s.brief, undefined);
  assert.doesNotMatch(JSON.stringify(s), /secret-reviewers|rows 1 to 40|Ravi|Meera/, "no text, role name or name");
});

test("a room that never used a feature has no new key: the summary is what it was, with every switch on or off", async () => {
  for (const features of [NO_FEATURES, ALL_FEATURES]) {
    const { room, call } = await newRoom(features);
    await call("send", "Asha", { text: "hello", human: true });
    await call("receive", "Ravi");
    await call("status", "Meera");
    const s = room.summary(T0 + MIN, null) as Json;
    assert.equal("brief" in s, false);
    assert.equal("tasks" in s, false);
  }
  // with the switches off, the summary is byte for byte the one a room with no brief or tasks always wrote
  const off = await newRoom(NO_FEATURES);
  await off.call("send", "Asha", { text: "hello", human: true });
  assert.equal(
    written(off.room, T0 + MIN),
    JSON.stringify({ id: "", created_day: "2026-12-18", ended: null, ended_day: null, lifetime_hours: 0, active_minutes: 0, members_added: 3, members_used: 1, senders: 1, messages_sent: 1, messages_read: 0, messages_expired: 0, turns: 1, reply_avg_seconds: null, max_message_bytes: 5, apps: { other: 1 }, calls: { other: 1 }, limits: { members_cap: 0, waiting_cap: 0, too_large: 0, inactive_recipients: 0, hop_limit: 0, throttled: {} }, errors: {}, files: { sent: {}, saved: 0, refused: {} } })
  );
});
