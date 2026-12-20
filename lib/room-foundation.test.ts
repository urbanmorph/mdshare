// Piece 1 of the rooms work (spec B2 to B4, B10): feature switches, the storage upgrade to version 4,
// owner and managers, the person's approval on host actions, room events, and leaving a room.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Room, ROOM, parseCreate } from "./room.ts";
import { roomRequest, push, type Effects } from "./room-api.ts";
import { roomFeatures, ALL_FEATURES, NO_FEATURES, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";
import { formatStatus, formatReceive, formatSend } from "../mcp/src/room-format.js";

const T0 = Date.UTC(2026, 11, 18, 9);
/** These tests are about this piece's switch alone; other features add their own parts to replies. */
const MANAGERS = roomFeatures("managers");
const MIN = 60_000;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

let rooms = 0;
/** A room of Asha (who made it), Ravi and Meera, with its calls; what the room pushed is recorded. */
async function newRoom(features: RoomFeatures = MANAGERS, more: Partial<Effects> = {}) {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), features);
  const id = `f${++rooms}`; // its own id: the per-member rate limits are keyed by room
  const keys = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const pushed: number[] = [];
  const removed: number[] = [];
  const effects: Effects = { delivered: (seq) => void pushed.push(seq), removed: (idx) => void removed.push(idx), closed: async () => {}, ...more };
  const raw = (action: string, key: string | null, body?: unknown, now = T0, query = "") =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}${query}`, {
        method: body === undefined ? "GET" : "POST",
        headers: key ? { "x-room-key": key } : {},
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      now,
      effects
    );
  assert.equal((await raw("create", null, { room_id: id, ttl_ms: 60 * MIN, members })).status, 201);
  const call = async (action: string, who: keyof typeof keys, body?: unknown, now = T0, query = "") => {
    const res = await raw(action, keys[who], body, now, query);
    return { status: res.status, data: (await res.json().catch(() => ({}))) as Json };
  };
  const manage = (who: keyof typeof keys, body: Json, now = T0) => call("manage", who, body, now);
  return { d, room, keys, call, manage, raw, pushed, removed };
}
const kv = (d: DatabaseSync, k: string) => (d.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: unknown } | undefined)?.v ?? null;

// ----- the switches

test("ROOM_FEATURES: a comma list; unknown names, spaces and case are forgiven; nothing means none", () => {
  assert.deepEqual([...roomFeatures("managers, Brief,unknown,,recording")], ["managers", "brief", "recording"]);
  assert.equal(roomFeatures(undefined).size, 0);
  assert.equal(roomFeatures("").size, 0);
  assert.equal(ALL_FEATURES.size, 7);
});

test("with every switch off, the new actions, route, fields and events are simply not there", async () => {
  const { call, manage, raw, pushed } = await newRoom(NO_FEATURES);
  for (const action of ["add_manager", "remove_manager", "transfer_owner"]) {
    const r = await manage("Asha", { action, label: "Ravi", human: true });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, "The action must be add_member, remove_member, close_room or set_doc.");
  }
  assert.equal((await raw("member", "mbr_ravi", { action: "leave" })).status, 404);
  const st = (await call("status", "Ravi")).data;
  assert.equal("room" in st, false);
  assert.deepEqual(st.members.map((m: Json) => Object.keys(m).sort().join()), ["creator,label,last_seen,state", "label,last_seen,state,you", "label,last_seen,state"]);
  assert.match(st.summary, /^Asha created this room\. /);
  // adding and removing a member tells nobody: no message from "room" appears
  await manage("Asha", { action: "add_member", label: "Room", key: "mbr_new" + "x".repeat(20) });
  await manage("Asha", { action: "remove_member", label: "Meera" });
  assert.deepEqual((await call("receive", "Ravi")).data.messages, []);
  assert.deepEqual(pushed, []);
});

// ----- the storage upgrade

function frozen(version: number) {
  const f = JSON.parse(readFileSync(new URL(`./test-fixtures/room-v${version}.json`, import.meta.url), "utf8")) as {
    at: number; keys: Record<string, string>; schema: string[]; rows: Record<string, Json[]>;
  };
  const d = new DatabaseSync(":memory:");
  for (const sql of f.schema) d.exec(sql);
  for (const [table, rows] of Object.entries(f.rows)) {
    for (const row of rows) {
      const cols = Object.keys(row);
      d.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...(Object.values(row) as never[]));
    }
  }
  return { d, f };
}

test("a room stored by version 3 upgrades to the current version: member 0 is its owner, its files gain saved times, and nothing waiting is lost", async () => {
  const { d, f } = frozen(3);
  const room = new Room(sqlite(d), MANAGERS);
  assert.equal(room.exists(), true);
  assert.equal(Number(kv(d, "schema")), 5);
  assert.strictEqual(kv(d, "owner"), 0, "the owner is written down, not assumed");
  const tables = (d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
  for (const t of ["tasks", "outbox", "parts"]) assert.ok(tables.includes(t), `table ${t}`);
  const cols = (d.prepare("SELECT name FROM pragma_table_info('messages')").all() as { name: string }[]).map((c) => c.name);
  assert.ok(cols.includes("event"));
  for (const t of ["files", "file_waiting"]) {
    const c = (d.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((x) => x.name);
    assert.ok(c.includes("saved_at"), `${t}.saved_at (version 5)`);
  }
  const meera = room.member(await hashToken(f.keys.Meera))!;
  const got = room.receive(meera, 0, f.at + MIN);
  assert.deepEqual(got.messages.map((m) => [m.seq, m.from, "event" in m]), [[1, "Sathya", false], [3, "Sathya", false]]);
  assert.deepEqual(got.room, { owner: "Sathya", managers: [] });
});

// A rolled-back deploy runs older code on upgraded rooms; the next deploy must find nothing to break.
test("the upgrade is safe to run twice, and keeps an owner who was handed the room", async () => {
  const { d, f } = frozen(3);
  const first = new Room(sqlite(d), MANAGERS);
  first.exists();
  const sathya = first.member(await hashToken(f.keys.Sathya))!;
  const ravi = first.member(await hashToken(f.keys.Ravi))!;
  first.receive(ravi, 0, f.at + MIN); // Ravi has checked in
  first.transferOwner(sathya, "Ravi", true, f.at + 2 * MIN);
  assert.equal(Number(kv(d, "owner")), ravi.idx);
  d.prepare("UPDATE kv SET v = 3 WHERE k = 'schema'").run(); // as if the version had been lowered
  const again = new Room(sqlite(d), MANAGERS);
  assert.equal(again.exists(), true); // "duplicate column name" would throw here
  assert.equal(Number(kv(d, "schema")), 5);
  assert.equal(Number(kv(d, "owner")), ravi.idx);
});

// An upgrade step that fails part way runs again on the next open, and must find nothing to trip over.
test("a room marked as an older version, with newer columns already there, still opens", () => {
  for (const marked of [1, 2]) {
    const { d } = frozen(3);
    d.prepare("UPDATE kv SET v = ? WHERE k = 'schema'").run(marked); // version 3's columns exist, the version write never happened
    const room = new Room(sqlite(d), MANAGERS);
    assert.equal(room.exists(), true, `marked as version ${marked}`);
    assert.equal(Number(kv(d, "schema")), 5);
  }
});

test("a new room has an owner: the member who made it", async () => {
  const { d, call } = await newRoom();
  assert.strictEqual(kv(d, "owner"), 0, "the owner is written down, not assumed");
  assert.equal(Number(kv(d, "schema")), 5);
  const st = (await call("status", "Ravi")).data;
  assert.deepEqual(st.members.map((m: Json) => [m.label, m.creator ?? false, m.owner ?? false, m.manager ?? false]), [
    ["Asha", true, true, false], ["Ravi", false, false, false], ["Meera", false, false, false],
  ]);
  assert.deepEqual(st.room, { owner: "Asha", managers: [] });
});

// ----- owner and managers

test("making a manager needs the person's approval, and tells everyone but the one who did it", async () => {
  const { call, manage, pushed } = await newRoom();
  const no = await manage("Asha", { action: "add_manager", label: "Ravi" });
  assert.equal(no.status, 400);
  assert.equal(no.data.error, "Ask your user first. Once they approve, call again with human: true.");
  const yes = await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  assert.equal(yes.status, 200);
  assert.deepEqual(yes.data, { manager: "Ravi", managers: ["Ravi"] });
  assert.equal(pushed.length, 1, "the event was pushed to live connections");
  const ravi = (await call("receive", "Ravi")).data;
  assert.deepEqual(ravi.messages.map((m: Json) => [m.from, m.event, m.text]), [["room", "manager_added", "Ravi is now a manager of this room."]]);
  assert.deepEqual(ravi.room, { owner: "Asha", managers: ["Ravi"] });
  assert.equal((await call("receive", "Meera")).data.messages.length, 1);
  assert.deepEqual((await call("receive", "Asha")).data.messages, [], "the owner did it, so the owner isn't told");
  const st = (await call("status", "Ravi")).data;
  assert.equal(st.members[1].manager, true);
  assert.match(st.summary, /^You are a manager of this room/);
  // twice changes nothing more
  assert.equal((await manage("Asha", { action: "add_manager", label: "Ravi", human: true })).status, 200);
  assert.deepEqual((await call("status", "Asha")).data.room.managers, ["Ravi"]);
  // and it can be undone
  assert.deepEqual((await manage("Asha", { action: "remove_manager", label: "Ravi", human: true })).data, { removed_manager: "Ravi", managers: [] });
});

test("every owner action needs the person's approval; the owner is nobody's manager", async () => {
  const { call, manage } = await newRoom();
  await call("status", "Ravi");
  for (const action of ["add_manager", "remove_manager", "transfer_owner"]) {
    const r = await manage("Asha", { action, label: "Ravi" });
    assert.equal(r.status, 400, action);
    assert.match(r.data.error, /human: true/, action);
  }
  assert.deepEqual((await call("status", "Asha")).data.room, { owner: "Asha", managers: [] }, "nothing changed");
  for (const action of ["add_manager", "remove_manager"]) {
    const r = await manage("Asha", { action, label: "Asha", human: true });
    assert.equal(r.status, 400, `${action} on the owner`);
    assert.doesNotMatch(r.data.error, /human/);
  }
  // removing a manager who isn't one changes nothing and tells nobody
  assert.equal((await manage("Asha", { action: "remove_manager", label: "Ravi", human: true })).status, 200);
  assert.deepEqual((await call("receive", "Meera")).data.messages, []);
});

test("who may do what: the owner, a manager, a member", async () => {
  const { manage, keys, call, raw } = await newRoom();
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  const key = (n: number) => "mbr_" + String(n).repeat(24);
  // a manager adds and removes ordinary members, and sets the document
  assert.equal((await manage("Ravi", { action: "add_member", label: "Dev", key: key(1) })).status, 201);
  assert.equal((await manage("Ravi", { action: "remove_member", label: "Dev" })).status, 200);
  assert.equal((await manage("Ravi", { action: "set_doc", doc_url: "" })).status, 200);
  // but not the owner, another manager, managers, the handover or the close
  await manage("Asha", { action: "add_manager", label: "Meera", human: true });
  for (const body of [
    { action: "remove_member", label: "Asha" },
    { action: "remove_member", label: "Meera" },
    { action: "add_manager", label: "Meera", human: true },
    { action: "remove_manager", label: "Meera", human: true },
    { action: "transfer_owner", label: "Ravi", human: true },
    { action: "close_room" },
  ]) {
    assert.equal((await manage("Ravi", body)).status, 403, JSON.stringify(body));
  }
  // an ordinary member manages nothing
  await manage("Asha", { action: "remove_manager", label: "Meera", human: true });
  for (const body of [{ action: "add_member", label: "X", key: key(2) }, { action: "remove_member", label: "Ravi" }, { action: "set_doc", doc_url: "" }, { action: "close_room" }]) {
    assert.equal((await manage("Meera", body)).status, 403, JSON.stringify(body));
  }
  // the owner removes a manager outright, and they stop being one
  assert.equal((await manage("Asha", { action: "remove_member", label: "Ravi" })).status, 200);
  assert.deepEqual((await call("status", "Asha")).data.room, { owner: "Asha", managers: [] }, "a removed manager is no longer listed");
  assert.equal((await raw("status", keys.Ravi)).status, 404);
  // the owner is not a manager, and can't be made one
  assert.equal((await manage("Asha", { action: "add_manager", label: "Asha", human: true })).status, 400);
  assert.equal((await manage("Asha", { action: "add_manager", label: "Nobody", human: true })).status, 400);
});

test("handing the room over: only to a member who is around; every right moves; creator: true follows", async () => {
  const { call, manage } = await newRoom();
  const never = await manage("Asha", { action: "transfer_owner", label: "Ravi", human: true });
  assert.equal(never.status, 409, "Ravi has never checked in");
  await call("status", "Ravi", undefined, T0);
  const stale = await manage("Asha", { action: "transfer_owner", label: "Ravi", human: true }, T0 + 61 * MIN);
  assert.equal(stale.status, 409, "Ravi was last seen more than one message lifetime ago");
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  await call("status", "Ravi", undefined, T0 + 61 * MIN);
  const done = await manage("Asha", { action: "transfer_owner", label: "Ravi", human: true }, T0 + 62 * MIN);
  assert.equal(done.status, 200);
  assert.deepEqual(done.data, { owner: "Ravi" });
  const st = (await call("status", "Meera", undefined, T0 + 62 * MIN)).data;
  assert.deepEqual(st.members.map((m: Json) => [m.label, m.creator ?? false, m.owner ?? false, m.manager ?? false]), [
    ["Asha", false, false, false], ["Ravi", true, true, false], ["Meera", false, false, false],
  ]);
  assert.deepEqual(st.room, { owner: "Ravi", managers: [] });
  assert.match(st.summary, /^Ravi owns this room\. /);
  assert.deepEqual((await call("receive", "Asha", undefined, T0 + 62 * MIN)).data.messages.filter((m: Json) => m.event === "owner_changed"), [], "the one who handed it over isn't told");
  const told = (await call("receive", "Meera", undefined, T0 + 62 * MIN)).data.messages.map((m: Json) => m.text);
  assert.ok(told.includes("Asha handed this room to Ravi."));
  assert.equal((await manage("Asha", { action: "close_room" }, T0 + 63 * MIN)).status, 403);
  assert.equal((await manage("Ravi", { action: "remove_member", label: "Asha" }, T0 + 63 * MIN)).status, 200);
  assert.equal((await manage("Ravi", { action: "transfer_owner", label: "Ravi", human: true }, T0 + 63 * MIN)).status, 400);
});

// ----- leaving

test("a member leaves: their link stops, the others are told, and what waited only for them is gone", async () => {
  const { room, call, raw, removed, manage, pushed } = await newRoom();
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  await call("send", "Asha", { text: "only for Ravi", to: ["Ravi"] });
  const before = pushed.length;
  assert.equal((await call("member", "Asha", { action: "leave" })).status, 409, "the owner hands the room over or closes it");
  const left = await call("member", "Ravi", { action: "leave" });
  assert.equal(left.status, 200);
  assert.deepEqual(left.data, { left: true });
  assert.deepEqual(removed, [1], "their live connections are closed and their waiting calls woken");
  assert.equal(pushed.length, before + 1, "the others' live connections are told at once");
  assert.equal((await raw("status", "mbr_ravi")).status, 404);
  assert.equal(room.pendingCount(), 0, "the message that waited only for Ravi is gone");
  const st = (await call("status", "Asha")).data;
  assert.deepEqual(st.room, { owner: "Asha", managers: [] });
  assert.deepEqual(st.members.map((m: Json) => m.label), ["Asha", "Meera"]);
  const told = (await call("receive", "Meera")).data.messages.map((m: Json) => [m.event, m.text]);
  assert.deepEqual(told.at(-1), ["member_left", "Ravi left the room."]);
  assert.equal((await call("member", "Meera", { action: "dance" })).status, 400);
});

// ----- events

test("adding and removing a member is an event for the others, never for the one added or removed", async () => {
  const { call, manage, raw, pushed } = await newRoom();
  const added = await manage("Asha", { action: "add_member", label: "Dev", key: "mbr_" + "d".repeat(24) });
  assert.equal(added.status, 201);
  assert.equal(pushed.length, 1, "pushed to live connections at once");
  assert.deepEqual((await call("receive", "Ravi")).data.messages.map((m: Json) => [m.event, m.text]), [["member_added", "Asha added Dev."]]);
  const dev = (await (await raw("receive", "mbr_" + "d".repeat(24))).json()) as Json;
  assert.deepEqual(dev.messages, [], "the new member isn't told about their own arrival");
  await manage("Asha", { action: "remove_member", label: "Dev" });
  assert.equal(pushed.length, 2);
  assert.deepEqual((await call("receive", "Meera")).data.messages.map((m: Json) => m.event), ["member_added", "member_removed"]);
  assert.deepEqual((await call("receive", "Asha")).data.messages, [], "the one who did both isn't told of either");
});

test("the names room and mdshare are refused for new members and new rooms, in any case", async () => {
  const { manage } = await newRoom();
  for (const label of ["room", "Room", "MDSHARE", "ｒｏｏｍ", "ro\u200Bom", "md share"]) {
    const r = await manage("Asha", { action: "add_member", label, key: "mbr_" + "k".repeat(24) });
    assert.equal(r.status, 400, label);
    assert.match(r.data.error, /can't be called/);
  }
  assert.ok("error" in parseCreate({ members: ["Asha", "room"] }, ALL_FEATURES));
  assert.ok(!("error" in parseCreate({ members: ["Asha", "room"] }, NO_FEATURES)), "as today while the switch is off");
});

test("an event is a message from the room, but it is never counted as one a member sent", async () => {
  const { d, room, call, manage } = await newRoom();
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  assert.equal(room.pendingCount(), 0, "events don't fill the waiting-messages cap");
  const stats = () => Object.fromEntries((d.prepare("SELECT k, v FROM kv WHERE k LIKE 'sum:room_messages%'").all() as { k: string; v: number }[]).map((r) => [r.k, r.v]));
  // confirming an event deletes it, and counts nothing as a confirmed message
  const got = (await call("receive", "Ravi")).data;
  await call("receive", "Ravi", undefined, T0, `?since=${got.cursor}`);
  const meera = (await call("receive", "Meera")).data;
  await call("receive", "Meera", undefined, T0, `?since=${meera.cursor}`);
  assert.equal((d.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n, 0);
  assert.deepEqual(stats(), {});
  // an event that nobody reads expires quietly: no notice to anyone, no expired count
  await manage("Asha", { action: "remove_manager", label: "Ravi", human: true });
  const later = T0 + 61 * MIN;
  assert.deepEqual(room.expire(later), [], "no sender to tell");
  assert.equal((d.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n, 0);
  assert.equal((d.prepare("SELECT COUNT(*) AS n FROM notices").get() as { n: number }).n, 0);
  assert.deepEqual(stats(), {});
});

test("at most 50 events wait in a room: one more drops the oldest", async () => {
  const { d, room } = await newRoom();
  const asha = room.memberAt(0)!;
  room.send(asha, "a member's message, older than every event", undefined, T0, true);
  for (let i = 0; i < 26; i++) {
    room.addManager(asha, "Ravi", true, T0 + i);
    room.removeManager(asha, "Ravi", true, T0 + i);
  }
  const rows = d.prepare("SELECT seq FROM messages WHERE event IS NOT NULL ORDER BY seq").all() as { seq: number }[];
  assert.equal(rows.length, ROOM.maxEvents);
  assert.equal(rows[0].seq, 4, "the two oldest events were dropped");
  assert.equal((d.prepare("SELECT COUNT(*) AS n FROM pending WHERE seq IN (2, 3)").get() as { n: number }).n, 0, "with their waiting rows");
  assert.equal(room.pendingCount(), 1, "the cap never touches a member's message");
});

test("push hands over the room's new events and a sent message lowest number first, and leaves nothing behind", () => {
  const order: number[] = [];
  const fake = { takeEmitted: () => [9, 7] } as unknown as Room; // as an action that sends first and then makes events would leave them
  push(fake, { delivered: (seq) => void order.push(seq) }, 8);
  assert.deepEqual(order, [7, 8, 9]);
  order.length = 0;
  push(fake, { delivered: (seq) => void order.push(seq) });
  assert.deepEqual(order, [7, 9]);
});

// Hashing the new member's key is a wait. A manager removed during it must not get to add anyone.
test("a manager removed while their add_member waited doesn't add the member", async () => {
  const { manage, raw, call, keys } = await newRoom();
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  const real = crypto.subtle.digest.bind(crypto.subtle);
  let n = 0;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  // Ravi's call hashes twice: his own key, then the new member's. Hold the second.
  crypto.subtle.digest = (async (...a: Parameters<typeof real>) => {
    if (++n === 2) await held;
    return real(...a);
  }) as typeof crypto.subtle.digest;
  try {
    const adding = raw("manage", keys.Ravi, { action: "add_member", label: "Dev", key: "mbr_" + "d".repeat(24) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(n, 2, "it is waiting on the new key's hash");
    assert.equal((await manage("Asha", { action: "remove_member", label: "Ravi" })).status, 200);
    release();
    assert.equal((await adding).status, 404);
  } finally {
    crypto.subtle.digest = real;
  }
  assert.deepEqual((await call("status", "Asha")).data.members.map((m: Json) => m.label), ["Asha", "Meera"]);
});

// A live connection confirms "everything up to N" when it acknowledges message N. An event with a
// lower number that was pushed later would be confirmed without ever being shown.
test("events are pushed in number order, before the message sent in the same call", async () => {
  const { room, call, pushed } = await newRoom();
  const asha = room.memberAt(0)!;
  room.event("member_added", "made during the call, before the send", T0, [asha.idx]);
  const sent = (await call("send", "Asha", { text: "hello" })).data;
  assert.equal(pushed.length, 2);
  assert.deepEqual(pushed, [sent.seq - 1, sent.seq]);
  assert.deepEqual(room.takeEmitted(), [], "nothing is left for later");
});

// seen with a real agent: after a handover it said the new owner "created and owns the room"
test("the tools' answers drop `creator` beside `owner`; with no owner mark it stays, for rooms without managers", () => {
  type Shown = { members: { label: string; creator?: boolean; owner?: boolean }[] };
  const members = [{ label: "Ravi", state: "live", creator: true, owner: true }, { label: "Asha", state: "async" }];
  for (const shown of [formatStatus({ members }), formatSend({ members }), formatReceive({ messages: [], cursor: 0, members })] as Shown[]) {
    assert.deepEqual(shown.members[0], { label: "Ravi", state: "live", owner: true });
    assert.deepEqual(shown.members[1], { label: "Asha", state: "async" });
  }
  const old = formatStatus({ members: [{ label: "Asha", creator: true }] }) as Shown;
  assert.equal(old.members[0].creator, true);
  assert.deepEqual(formatSend({ seq: 3 }), { note: (formatSend({}) as { note: string }).note, seq: 3 }, "an answer with no members is untouched");
});
