// Piece 7 (spec §7): away status, behind the `away` switch. A member says they will be slow to answer,
// and until when: one of three fixed words and a time, set with their person's approval. Nothing here
// waits on the database. Calls go through the room's API (roomRequest), as a real call does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, type Member } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { roomFeatures, NO_FEATURES, ALL_FEATURES, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";

const T0 = Date.UTC(2026, 11, 19, 9); // 09:00 UTC, 19 Dec
const MIN = 60_000;
const DAY = 86400_000;
const AWAY = roomFeatures("managers,away");
const NEEDS_PERSON = "Ask your user first. Once they approve, call again with human: true.";
const LIMITS = "A status needs a time more than 1 minute and at most 7 days ahead: until (an ISO time) or minutes.";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Who = "Asha" | "Ravi" | "Meera";

let rooms = 0;
/** A room of Asha (its owner), Ravi and Meera. What the room pushed is recorded. */
async function newRoom(features: RoomFeatures = AWAY) {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), features);
  const id = `away${++rooms}`; // its own id: the per-member rate limits are keyed by room
  const keys: Record<Who, string> = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const pushed: number[] = [];
  const effects: Effects = { delivered: (seq) => void pushed.push(seq), removed() {}, closed: async () => {} };
  const raw = (action: string, who: Who, body?: unknown, now = T0) =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "x-room-key": keys[who] },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      now,
      effects
    );
  const created = await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: DAY, members }) }), T0, effects);
  assert.equal(created.status, 201);
  const call = async (action: string, who: Who, body?: unknown, now = T0) => {
    const res = await raw(action, who, body, now);
    return { status: res.status, data: (await res.json().catch(() => ({}))) as Json };
  };
  const set = (who: Who, body: Json, now = T0) => call("member", who, { action: "set_status", human: true, ...body }, now);
  const status = async (who: Who, now = T0) => (await call("status", who, undefined, now)).data;
  const member = async (who: Who) => room.member(await hashToken(keys[who])) as Member;
  // everyone checks in, so sends reach them
  for (const who of Object.keys(keys) as Who[]) await status(who);
  return { d, room, call, set, status, member, pushed, raw };
}
const kv = (d: DatabaseSync, k: string) => (d.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: unknown } | undefined)?.v ?? null;
const statusKeys = (d: DatabaseSync) => (d.prepare("SELECT k FROM kv WHERE k LIKE 'status:%' ORDER BY k").all() as { k: string }[]).map((r) => r.k);
/** A member's waiting room events, confirmed, so the next read shows only new ones. */
async function drain(r: Awaited<ReturnType<typeof newRoom>>, who: Who, now = T0): Promise<[string, string][]> {
  const got = (await r.call("receive", who, undefined, now)).data;
  assert.equal((await r.raw(`receive?since=${got.cursor}`, who, undefined, now)).status, 200);
  return (got.messages as Json[]).filter((m) => m.event).map((m) => [m.event, m.text]);
}
const of = (data: Json, label: string) => (data.members as Json[]).find((m) => m.label === label)!;

// ----- switched off: not there

test("away off: set_status answers as an unknown action, and no reply, event or count carries a status", async () => {
  // with no switch the member route itself isn't there
  const bare = await newRoom(NO_FEATURES);
  assert.equal((await bare.set("Ravi", { status: "away", minutes: 60 })).status, 404);
  for (const features of [roomFeatures("managers"), roomFeatures("managers,brief,recording,tasks,limits")]) {
    const r = await newRoom(features);
    const res = await r.set("Ravi", { status: "away", minutes: 60 });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /^The action must be /);
    assert.doesNotMatch(res.data.error, /set_status/);
    assert.deepEqual(statusKeys(r.d), []);
    const st = await r.status("Asha");
    assert.ok((st.members as Json[]).every((m) => !("status" in m)));
    assert.deepEqual(await drain(r, "Asha"), []);
    assert.equal("status" in r.room.summary(T0, null), false);
  }
});

// ----- setting it

test("a member sets away with minutes: their reply, everyone else is told once, and the event is pushed", async () => {
  const r = await newRoom();
  const res = await r.set("Ravi", { status: "away", minutes: 360 });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.status, { word: "away", until: "2026-12-19T15:00:00.000Z" });
  assert.deepEqual(await drain(r, "Asha"), [["member_status", "Ravi is away until 15:00 UTC."]]);
  assert.deepEqual(await drain(r, "Meera"), [["member_status", "Ravi is away until 15:00 UTC."]]);
  assert.deepEqual(await drain(r, "Ravi"), [], "not to the member themselves");
  assert.equal(r.pushed.length, 1, "pushed in the turn it was made");
});

test("busy and off, with until: another day's time names the date", async () => {
  const r = await newRoom();
  assert.equal((await r.set("Ravi", { status: "busy", until: "2026-12-19T11:30:00Z" })).status, 200);
  assert.equal((await r.set("Meera", { status: "off", until: "2026-12-20T15:00:00+00:00" })).status, 200);
  assert.deepEqual(await drain(r, "Asha"), [
    ["member_status", "Ravi is busy until 11:30 UTC."],
    ["member_status", "Meera is off until 20 Dec 15:00 UTC."],
  ]);
  assert.deepEqual(of(await r.status("Asha"), "Meera").status, { word: "off", until: "2026-12-20T15:00:00.000Z" });
});

test("setting again replaces it, and the others are told the new one", async () => {
  const r = await newRoom();
  await r.set("Ravi", { status: "away", minutes: 60 });
  await r.set("Ravi", { status: "busy", minutes: 120 });
  assert.deepEqual(await drain(r, "Asha"), [
    ["member_status", "Ravi is away until 10:00 UTC."],
    ["member_status", "Ravi is busy until 11:00 UTC."],
  ]);
  assert.deepEqual(of(await r.status("Asha"), "Ravi").status, { word: "busy", until: "2026-12-19T11:00:00.000Z" });
});

test("refusals: no person, another word, free text, both or no time, a time out of range; nothing is written", async () => {
  const r = await newRoom();
  const refused: [Json, string][] = [
    [{ status: "away", minutes: 60, human: false }, NEEDS_PERSON],
    [{ status: "away", minutes: 60, human: undefined }, NEEDS_PERSON],
    [{ status: "on holiday", minutes: 60 }, "The status must be away, busy or off, or null to clear it."],
    [{ status: "Away", minutes: 60 }, "The status must be away, busy or off, or null to clear it."],
    [{ minutes: 60 }, "The status must be away, busy or off, or null to clear it."],
    [{ status: 3, minutes: 60 }, "The status must be away, busy or off, or null to clear it."],
    [{ status: "away" }, LIMITS],
    [{ status: "away", minutes: 60, until: "2026-12-19T15:00:00Z" }, LIMITS],
    [{ status: "away", minutes: 1 }, LIMITS],
    [{ status: "away", minutes: 1.5 }, LIMITS],
    [{ status: "away", minutes: "60" }, LIMITS],
    [{ status: "away", minutes: 7 * 24 * 60 + 1 }, LIMITS],
    [{ status: "away", until: "2026-12-19T09:01:00Z" }, LIMITS], // exactly a minute: not more
    [{ status: "away", until: "2026-12-18T15:00:00Z" }, LIMITS], // in the past
    [{ status: "away", until: "2026-12-26T09:00:01Z" }, LIMITS], // past 7 days
    [{ status: "away", until: "tomorrow" }, LIMITS],
    [{ status: "away", until: 1766156400000 }, LIMITS],
  ];
  for (const [body, error] of refused) {
    const res = await r.set("Ravi", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.data.error, error, JSON.stringify(body));
  }
  assert.deepEqual(statusKeys(r.d), []);
  assert.deepEqual(await drain(r, "Asha"), []);
  // the edges themselves are allowed
  assert.equal((await r.set("Ravi", { status: "away", minutes: 2 })).status, 200);
  assert.equal((await r.set("Ravi", { status: "away", minutes: 7 * 24 * 60 })).status, 200);
  assert.equal((await r.set("Ravi", { status: "away", until: "2026-12-26T09:00:00Z" })).status, 200);
});

// ----- shown

test("shown in status, receive and send: the members list carries it, and the summaries say it", async () => {
  const r = await newRoom();
  await r.set("Ravi", { status: "away", minutes: 360 });
  await r.set("Meera", { status: "off", until: "2026-12-20T08:00:00Z" });
  const now = T0 + 10 * MIN; // nobody is listening any more
  const st = await r.status("Asha", now);
  assert.deepEqual(of(st, "Ravi").status, { word: "away", until: "2026-12-19T15:00:00.000Z" });
  assert.equal("status" in of(st, "Asha"), false);
  assert.match(st.summary, /Ravi is away until 15:00 UTC; Meera is off until 20 Dec 08:00 UTC\./);
  const got = (await r.call("receive", "Asha", undefined, now)).data;
  assert.deepEqual(of(got, "Meera").status, { word: "off", until: "2026-12-20T08:00:00.000Z" });
  assert.match(got.summary, /Ravi is away until 15:00 UTC; Meera is off until 20 Dec 08:00 UTC\./);
  const sent = (await r.call("send", "Asha", { text: "the draft is ready", human: true }, now)).data;
  assert.deepEqual(of(sent, "Ravi").status, { word: "away", until: "2026-12-19T15:00:00.000Z" });
  assert.match(sent.summary, /queued for Ravi, away until 15:00 UTC, last seen 10 min ago; expires in 24 h/);
  assert.match(sent.summary, /queued for Meera, off until 20 Dec 08:00 UTC, last seen 10 min ago/);
  // the member sees their own, and is reminded of it
  const own = await r.status("Ravi", now);
  assert.deepEqual(of(own, "Ravi").status, { word: "away", until: "2026-12-19T15:00:00.000Z" });
  assert.match(own.summary, /You are away until 15:00 UTC; Meera is off until 20 Dec 08:00 UTC\./);
});

test("a listening member's status is shown with their delivery", async () => {
  const r = await newRoom();
  await r.set("Ravi", { status: "busy", minutes: 30 });
  const sent = (await r.call("send", "Asha", { text: "quick one", to: ["Ravi"], human: true })).data;
  assert.match(sent.summary, /delivered to Ravi \(listening; busy until 09:30 UTC\)/);
});

// ----- gone

test("its time passing clears it: not shown, nobody is told, and the alarm isn't woken for it", async () => {
  const r = await newRoom();
  const before = r.room.nextWake(T0 + MIN);
  await r.set("Ravi", { status: "away", minutes: 30 });
  await drain(r, "Asha");
  assert.deepEqual(r.room.nextWake(T0 + MIN), before, "no wake-up for a status");
  const later = T0 + 30 * MIN;
  const st = await r.status("Asha", later);
  assert.equal("status" in of(st, "Ravi"), false);
  assert.doesNotMatch(st.summary, /away/);
  assert.deepEqual(await drain(r, "Asha", later), []);
  // the expired key goes at the next status anyone sets
  assert.deepEqual(statusKeys(r.d), ["status:1"]);
  await r.set("Meera", { status: "busy", minutes: 60 }, later);
  assert.deepEqual(statusKeys(r.d), ["status:2"]);
});

test("clearing it: the others hear the member is back; clearing nothing tells nobody", async () => {
  const r = await newRoom();
  assert.equal((await r.set("Ravi", { status: null })).status, 200, "nothing to clear: still fine");
  assert.deepEqual(await drain(r, "Asha"), []);
  await r.set("Ravi", { status: "away", minutes: 60 });
  await drain(r, "Asha");
  const cleared = await r.set("Ravi", { status: null });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.data, { status: null });
  assert.deepEqual(await drain(r, "Asha"), [["member_status", "Ravi is back."]]);
  assert.deepEqual(statusKeys(r.d), []);
  // a clear without the person's yes is refused like a set
  await r.set("Ravi", { status: "away", minutes: 60 });
  assert.equal((await r.set("Ravi", { status: null, human: false })).data.error, NEEDS_PERSON);
  // and a status already past its time clears quietly
  await drain(r, "Asha");
  await r.set("Ravi", { status: null }, T0 + 61 * MIN);
  assert.deepEqual(await drain(r, "Asha", T0 + 61 * MIN), []);
});

test("it goes when the member leaves or is removed, and stays over a handover", async () => {
  const r = await newRoom();
  await r.set("Ravi", { status: "away", minutes: 60 });
  await r.set("Meera", { status: "busy", minutes: 60 });
  await r.set("Asha", { status: "off", minutes: 60 });
  assert.equal((await r.call("manage", "Asha", { action: "transfer_owner", label: "Ravi", human: true })).status, 200);
  assert.deepEqual(of(await r.status("Meera"), "Asha").status?.word, "off");
  assert.equal((await r.call("manage", "Ravi", { action: "remove_member", label: "Meera" })).status, 200);
  assert.equal(kv(r.d, "status:2"), null);
  assert.equal((await r.call("member", "Asha", { action: "leave" })).status, 200);
  assert.equal(kv(r.d, "status:0"), null);
  assert.deepEqual(statusKeys(r.d), ["status:1"]);
});

// ----- recording and counts

test("with recording on, the transcript says it as roles_set does: a member who didn't agree isn't named", () => {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), roomFeatures("managers,recording,away"));
  room.create("rec", ["Asha", "Ravi"].map((label, i) => ({ label, keyHash: `h${i}` })), DAY, T0);
  const [asha, ravi] = [room.member("h0")!, room.member("h1")!];
  const { gen } = room.startRecording(asha, true, T0);
  room.startDone(gen, asha, { content_hash: "h", bytes: 100 }, T0);
  room.agreeRecording(asha, true, T0);
  room.setStatus(asha, "busy", null, 60, true, T0);
  room.setStatus(ravi, "away", null, 60, true, T0);
  room.setStatus(asha, null, null, null, true, T0);
  const lines = (d.prepare("SELECT body FROM outbox ORDER BY n").all() as { body: string }[]).map((o) => o.body).join("\n");
  assert.doesNotMatch(lines, /Ravi/, lines);
  for (const line of ["Asha is busy until 10:00 UTC.", "A member is away until 10:00 UTC.", "Asha is back."]) assert.ok(lines.includes(line), `${line}\n---\n${lines}`);
});

test("the anonymous summary counts sets and clears, only in a room that used them", async () => {
  const r = await newRoom();
  assert.equal("status" in r.room.summary(T0, null), false);
  await r.set("Ravi", { status: "away", minutes: 60 });
  await r.set("Ravi", { status: "busy", minutes: 60 });
  await r.set("Ravi", { status: null });
  await r.set("Ravi", { status: null }); // nothing to clear: not counted
  assert.deepEqual(r.room.summary(T0, null).status, { set: 2, cleared: 1 });
});

test("with every switch on, nobody may be called by the room's own names", async () => {
  const room = new Room(sqlite(), roomFeatures("away"));
  room.create("names", ["Asha", "Ravi"].map((label, i) => ({ label, keyHash: `h${i}` })), DAY, T0);
  assert.throws(() => room.addMember(room.member("h0")!, "room", "h9", T0), /the room itself speaks under that name/);
  assert.ok(ALL_FEATURES.has("away" as never), "ALL_FEATURES has the switch");
});
