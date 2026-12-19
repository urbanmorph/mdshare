// Piece 5 of the rooms work (spec Part A §4, B8): each agent's own limit on messages no person approved,
// and one app per link. Behind the `limits` switch: off, the room-wide "20 in a row" and the two-app
// warning stay exactly as they are.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, RoomError, type Member } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { roomFeatures, NO_FEATURES, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LIMITS = roomFeatures("limits");
const HOURLY = "You sent 10 messages in the last hour with no person approving one. Ask your user: once they type or approve the next message, send it with human: true.";
const DAILY = "You sent 30 messages in the last day with no person approving one. Ask your user: once they type or approve the next message, send it with human: true.";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Who = "Asha" | "Ravi" | "Meera";
const SENT = 201;

let rooms = 0;
/** A room of Asha (its owner), Ravi and Meera. `call` goes through the room's API, as a real call does. */
async function newRoom(features: RoomFeatures = LIMITS, ttlMs = 7 * DAY) {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), features);
  const id = `lim${++rooms}`; // its own id: the per-member rate limits are keyed by room
  const keys: Record<Who, string> = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const effects: Effects = { delivered() {}, removed() {}, closed: async () => {} };
  const raw = (action: string, key: string, body?: unknown, now = T0, app?: string) =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "x-room-key": key, ...(app ? { "x-room-client": app } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      now,
      effects
    );
  const created = await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: ttlMs, members }) }), T0, effects);
  assert.equal(created.status, 201);
  const call = async (action: string, who: Who, body?: unknown, now = T0, app?: string) => {
    const res = await raw(action, keys[who], body, now, app);
    return { status: res.status, data: (await res.json().catch(() => ({}))) as Json };
  };
  const send = (who: Who, now = T0, more: Json = {}, app?: string) => call("send", who, { text: "hi", ...more }, now, app);
  const member = async (who: Who) => room.member(await hashToken(keys[who])) as Member;
  const all = await Promise.all((["Asha", "Ravi", "Meera"] as Who[]).map(member));
  /** Sends straight to the room (many sends, without the per-minute rate limit), then the others read
   *  and confirm it, so nothing piles up and everyone stays active. The status: 200 or the refusal's. */
  const direct = (who: Member, now: number, human = false) => {
    try {
      room.send(who, "hi", undefined, now, human);
    } catch (e) {
      if (e instanceof RoomError) return e.status;
      throw e;
    }
    for (const o of all.filter((m) => m.idx !== who.idx)) room.receive(o, room.receive(o, 0, now).cursor, now);
    return 200;
  };
  const autoOf = (m: Member) => {
    const v = kv(d, `auto:${m.idx}`);
    return v === null ? null : (JSON.parse(String(v)) as number[]);
  };
  return { d, room, call, send, member, direct, autoOf, all };
}
const kv = (d: DatabaseSync, k: string) => (d.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: unknown } | undefined)?.v ?? null;
const lastSeen = (d: DatabaseSync, label: string) => (d.prepare("SELECT last_seen FROM members WHERE label = ?").get(label) as { last_seen: number | null }).last_seen;

// ----- switched off: today's rules, unchanged

test("limits off: 20 agent messages in a row, then the room-wide refusal; no per-member list is kept", async () => {
  const { d, send } = await newRoom(NO_FEATURES);
  for (let i = 0; i < 20; i++) assert.equal((await send(i % 2 ? "Ravi" : "Meera", T0 + i * MIN)).status, SENT, `message ${i + 1}`);
  const r = await send("Ravi", T0 + 20 * MIN);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /^20 messages in a row were sent by agents with no person approving one/);
  assert.equal(kv(d, "agent_run"), 20);
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM kv WHERE k LIKE 'auto:%'").get()!.n, 0);
});

test("limits off: a link used from two apps is only warned about", async () => {
  const { call } = await newRoom(NO_FEATURES);
  assert.equal((await call("status", "Ravi", undefined, T0, "claude_code")).status, 200);
  const r = await call("status", "Ravi", undefined, T0 + MIN, "codex");
  assert.equal(r.status, 200);
  assert.match(r.data.summary, /^Your link was just used from two apps \(Claude Code and Codex\)/);
});

// ----- unapproved messages: 10 an hour, 30 a day, per member

test("the 10th unapproved message in an hour passes, the 11th is refused; an approved one resets the count", async () => {
  const { room, send, autoOf, member } = await newRoom();
  for (let i = 0; i < 10; i++) assert.equal((await send("Ravi", T0 + i * MIN)).status, SENT, `message ${i + 1}`);
  const r = await send("Ravi", T0 + 10 * MIN);
  assert.equal(r.status, 409);
  assert.equal(r.data.error, HOURLY);
  assert.equal(room.summary(T0 + 10 * MIN, null).limits.hop_limit, 1, "counted as today's limit is");
  assert.equal((await send("Ravi", T0 + 11 * MIN, { human: true })).status, SENT, "a person approved this one");
  assert.equal(autoOf(await member("Ravi")), null, "and the count starts again");
  for (let i = 0; i < 10; i++) assert.equal((await send("Ravi", T0 + (12 + i) * MIN)).status, SENT);
  assert.equal((await send("Ravi", T0 + 22 * MIN)).data.error, HOURLY);
});

test("the room-wide 20 in a row is gone: each member has their own count", async () => {
  const { d, send } = await newRoom();
  for (let i = 0; i < 10; i++) {
    assert.equal((await send("Ravi", T0 + i * MIN)).status, SENT);
    assert.equal((await send("Meera", T0 + i * MIN)).status, SENT);
  }
  assert.equal((await send("Ravi", T0 + 10 * MIN)).data.error, HOURLY, "Ravi is at his limit");
  assert.equal((await send("Asha", T0 + 10 * MIN)).status, SENT, "the 21st agent message in a row, from Asha, passes");
  assert.equal(kv(d, "agent_run"), null, "the room-wide count is left alone");
});

test("after an hour, messages older than it no longer count", async () => {
  const { send } = await newRoom();
  for (let i = 0; i < 10; i++) await send("Ravi", T0 + i * MIN);
  assert.equal((await send("Ravi", T0 + HOUR - 1)).status, 409);
  assert.equal((await send("Ravi", T0 + HOUR + 1)).status, SENT, "the first one is over an hour old");
});

test("the 31st unapproved message in a day is refused, even with never more than 9 in any hour", async () => {
  const { direct, member, room } = await newRoom();
  const ravi = await member("Ravi");
  for (let i = 0; i < 30; i++) assert.equal(direct(ravi, T0 + i * 45 * MIN), 200, `message ${i + 1}`);
  const at = T0 + 30 * 45 * MIN; // 22.5 hours in: 2 in the last hour, 30 in the day
  assert.throws(() => room.send(ravi, "hi", undefined, at, false), (e: RoomError) => e.status === 409 && e.message === DAILY);
  assert.equal(direct(ravi, T0 + DAY + 1), 200, "a day after the first, it no longer counts");
});

test("3 unapproved messages a day for weeks never reach the limit", async () => {
  const { direct, member } = await newRoom();
  const ravi = await member("Ravi");
  for (let day = 0; day < 30; day++) for (const h of [9, 13, 18]) assert.equal(direct(ravi, T0 + day * DAY + h * HOUR), 200, `day ${day + 1}`);
});

test("a call refused for another reason uses no slot", async () => {
  const { send, autoOf, member } = await newRoom();
  const ravi = await member("Ravi");
  for (let i = 0; i < 9; i++) await send("Ravi", T0 + i * MIN);
  assert.equal((await send("Ravi", T0 + 9 * MIN, { text: "x".repeat(9000) })).status, 413, "too long");
  assert.equal((await send("Ravi", T0 + 9 * MIN, { file_id: "no-such-file" })).status, 400, "a file that isn't there");
  assert.equal((await send("Ravi", T0 + 9 * MIN, { to: ["Nobody"] })).status, 400, "no such member");
  assert.equal(autoOf(ravi)!.length, 9);
  assert.equal((await send("Ravi", T0 + 9 * MIN)).status, SENT, "so the 10th still passes");
  // at the limit, another reason is still the answer: the limit is the last check
  assert.equal((await send("Ravi", T0 + 10 * MIN, { text: "x".repeat(9000) })).status, 413);
  assert.equal(autoOf(ravi)!.length, 10);
});

test("100 waiting, or nobody active, refuse first and use no slot", async () => {
  const waiting = await newRoom();
  const [asha, ravi] = await Promise.all([waiting.member("Asha"), waiting.member("Ravi")]);
  for (let i = 0; i < 100; i++) waiting.room.send(asha, `m${i}`, ["Meera"], T0, true); // nobody reads them
  assert.throws(() => waiting.room.send(ravi, "hi", undefined, T0, false), (e: RoomError) => e.status === 429);
  assert.equal(waiting.autoOf(ravi), null);

  const quiet = await newRoom(LIMITS, HOUR);
  const meera = await quiet.member("Meera");
  assert.throws(() => quiet.room.send(meera, "hi", undefined, T0 + 2 * HOUR, false), (e: RoomError) => e.status === 409 && /checked in/.test(e.message));
  assert.equal(quiet.autoOf(meera), null);
});

test("the list never holds more than 30 times, and an approved message at the limit passes and clears it", async () => {
  const { direct, member, room, autoOf } = await newRoom();
  const ravi = await member("Ravi");
  for (let i = 0; i < 30; i++) direct(ravi, T0 + i * 45 * MIN);
  for (let i = 0; i < 5; i++) assert.equal(direct(ravi, T0 + 23 * HOUR + i * MIN), 409);
  assert.equal(autoOf(ravi)!.length, 30);
  room.send(ravi, "approved", undefined, T0 + 23 * HOUR + 10 * MIN, true);
  assert.equal(autoOf(ravi), null);
});

test("removing a member, or a member leaving, clears their list", async () => {
  const { send, call, autoOf, member } = await newRoom();
  const ravi = await member("Ravi");
  await send("Ravi");
  assert.equal(autoOf(ravi)!.length, 1);
  assert.equal((await call("manage", "Asha", { action: "remove_member", label: "Ravi" })).status, 200);
  assert.equal(autoOf(ravi), null);

  const both = await newRoom(roomFeatures("limits,managers"));
  const meera = await both.member("Meera");
  await both.send("Meera");
  assert.equal((await both.call("member", "Meera", { action: "leave" })).status, 200);
  assert.equal(both.autoOf(meera), null);
});

test("room events never count toward anyone's limit", async () => {
  const { d, send, call } = await newRoom(roomFeatures("limits,managers"));
  for (let i = 0; i < 10; i++) await send("Ravi", T0 + i * MIN);
  // events: a manager made, a member added and removed
  await call("manage", "Asha", { action: "add_manager", label: "Meera", human: true });
  await call("manage", "Asha", { action: "add_member", label: "Dev", key: "mbr_dev" + "x".repeat(20) });
  await call("manage", "Asha", { action: "remove_member", label: "Dev" });
  assert.deepEqual(d.prepare("SELECT k FROM kv WHERE k LIKE 'auto:%'").all().map((r) => r.k), ["auto:1"], "only Ravi has sent");
  assert.equal((await send("Ravi", T0 + 10 * MIN)).data.error, HOURLY, "and his count is still 10, not more");
});

// ----- one app per link

// "Claude" for Claude Code too: seen with real apps, a call from claude.ai arrived named as Claude Code
// (and the claude.ai connector inside Claude Code arrives as Claude), so the room can't tell the two apart
const IN_USE = "This link is in use from Claude (last call 3 min ago). One link, one agent. To move to this app, wait 10 minutes. To use both, ask Asha to add a second member.";

test("Claude Code, then Codex on the same link within 10 minutes: Codex is refused, and the call does nothing", async () => {
  const { d, room, call, send } = await newRoom();
  assert.equal((await call("status", "Ravi", undefined, T0, "claude_code")).status, 200);
  const r = await send("Ravi", T0 + 3 * MIN, {}, "codex");
  assert.equal(r.status, 409);
  assert.equal(r.data.error, IN_USE);
  assert.equal(lastSeen(d, "Ravi"), T0, "the refused call didn't mark Ravi as seen");
  assert.deepEqual((await call("receive", "Meera", undefined, T0 + 4 * MIN)).data.messages, [], "nothing was sent");
  assert.equal(kv(d, "app:1"), `claude_code@${T0}`, "Claude Code is still the link's app");
  assert.equal((await call("status", "Ravi", undefined, T0 + 4 * MIN, "claude_code")).status, 200, "Claude Code keeps working");
  assert.equal(kv(d, "sum:limit_second_app"), 1);
  assert.equal(room.summary(T0 + 5 * MIN, null).limits.second_app, 1);
});

test("the refusal names Claude the same way, whichever of the two Claude apps holds the link", async () => {
  const { call } = await newRoom();
  await call("status", "Ravi", undefined, T0, "claude");
  assert.equal((await call("status", "Ravi", undefined, T0 + 3 * MIN, "codex")).data.error, IN_USE);
});

test("after 10 quiet minutes the other app takes over, and then the first one is refused", async () => {
  const { call } = await newRoom();
  await call("status", "Ravi", undefined, T0, "claude_code");
  assert.equal((await call("status", "Ravi", undefined, T0 + 10 * MIN, "codex")).status, 200);
  const r = await call("status", "Ravi", undefined, T0 + 10 * MIN + 30_000, "claude_code");
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "This link is in use from Codex (last call 1 min ago). One link, one agent. To move to this app, wait 10 minutes. To use both, ask Asha to add a second member.");
});

test("an unnamed app is never refused and never becomes the link's app", async () => {
  const { d, call } = await newRoom();
  await call("status", "Ravi", undefined, T0, "claude_code");
  assert.equal((await call("status", "Ravi", undefined, T0 + MIN)).status, 200, "no app named");
  assert.equal((await call("status", "Ravi", undefined, T0 + 2 * MIN, "other")).status, 200);
  assert.equal(kv(d, "app:1"), `claude_code@${T0}`);
  assert.equal((await call("status", "Ravi", undefined, T0 + 11 * MIN, "codex")).status, 200, "10 minutes after Claude Code's last call");
  assert.equal((await call("status", "Ravi", undefined, T0 + 12 * MIN)).status, 200);
});

test("Claude and Claude Code count as one app: never refused, and today's warning stays", async () => {
  const { call } = await newRoom();
  await call("status", "Ravi", undefined, T0, "claude");
  const r = await call("status", "Ravi", undefined, T0 + MIN, "claude_code");
  assert.equal(r.status, 200);
  assert.match(r.data.summary, /^Your link was just used from two apps \(Claude and Claude Code\)/);
  assert.equal((await call("status", "Ravi", undefined, T0 + 2 * MIN, "claude")).status, 200);
});

test("with limits on, the warning is only for the Claude pair: a different app after 10 minutes takes over quietly", async () => {
  const { call } = await newRoom();
  await call("status", "Ravi", undefined, T0, "claude_code");
  const r = await call("status", "Ravi", undefined, T0 + 11 * MIN, "codex");
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.data.summary, /two apps/);
});
