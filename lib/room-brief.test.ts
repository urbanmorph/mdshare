// Piece 2 (spec §1, B5): the room's brief. Behind the `brief` switch. Two calls wait on the database
// (set_brief's lookup, accept_brief's read of the hash now), and after any call the room may read the
// brief's state (at most every 15 minutes). Each wait here can be held and released by the test, so
// every "after the wait" case is forced.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, type BriefRead, type Sql } from "./room.ts";
import { roomRequest, push, type Effects } from "./room-api.ts";
import { briefAfterCall } from "./room-brief.ts";
import { roomFeatures, NO_FEATURES, ALL_FEATURES, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";
import { formatManage } from "../mcp/src/room-format.js";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;
const DAY = 86400_000;
const BRIEF = roomFeatures("managers,brief");
const URL1 = "https://mdshare.live/d/brief01?key=cmt_" + "c".repeat(32);
const URL2 = "https://mdshare.live/d/brief02?key=viw_" + "v".repeat(32);
const NEEDS_PERSON = "Ask your user first. Once they approve, call again with human: true.";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Who = "Asha" | "Ravi" | "Meera";
const ok = (hash: string, expires_at: string | null = new Date(T0 + 30 * DAY).toISOString()): BriefRead => ({ state: "ok", hash, bytes: 900, expires_at });

/** The database as the brief sees it: links that may be a brief, and each one's state now. A step can be
 *  held (until released) or made to fail. */
function fakeDb() {
  const links = new Map<string, { url: string; doc_id: string; link_id: string } | { error: string }>([
    [URL1, { url: URL1, doc_id: "brief01", link_id: "L1" }],
    [URL2, { url: URL2, doc_id: "brief02", link_id: "L2" }],
  ]);
  const states = new Map<string, BriefRead>([["brief01", ok("h1")], ["brief02", ok("g1")]]);
  const calls: string[] = [];
  const held = new Map<string, Promise<void>>();
  const failing = new Set<string>();
  const step = async (name: string) => {
    calls.push(name);
    await held.get(name);
    if (failing.has(name)) throw new Error(`${name} failed: secret text`);
  };
  const fx = {
    briefLink: async (url: string) => {
      await step("link");
      return links.get(url) ?? { error: "That document link doesn't open a document: it may be revoked, expired or mistyped" };
    },
    briefState: async (docId: string, _linkId: string) => {
      await step(`state:${docId}`);
      return states.get(docId) ?? { state: "gone" as const, why: "it was deleted", hash: null, bytes: 0, expires_at: null };
    },
  };
  /** Holds a step until the returned function is called. */
  const hold = (name: string) => {
    let release!: () => void;
    held.set(name, new Promise<void>((r) => (release = r)));
    return () => {
      held.delete(name);
      release();
    };
  };
  return { fx, links, states, calls, hold, failing };
}

let rooms = 0;
async function newRoom(features: RoomFeatures = BRIEF, waitMs?: number) {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), features);
  const id = `brief${++rooms}`; // its own id: the per-member rate limits are keyed by room
  const keys: Record<Who, string> = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const db = fakeDb();
  const effects: Effects = {
    delivered() {},
    removed() {},
    // as the Durable Object's deleteAll: the room's storage is gone
    closed: async () => {
      for (const t of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) d.exec(`DROP TABLE ${t.name}`);
    },
    ...db.fx,
    ...(waitMs ? { briefWaitMs: waitMs } : {}),
  };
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
  const created = await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 7 * DAY, members }) }), T0, effects);
  assert.equal(created.status, 201);
  const call = async (action: string, who: Who, body?: unknown, now = T0) => {
    const res = await raw(action, who, body, now);
    return { status: res.status, data: (await res.json().catch(() => ({}))) as Json };
  };
  const manage = (who: Who, body: Json, now = T0) => call("manage", who, body, now);
  const accept = (who: Who, hash: string, now = T0, human = true) => call("member", who, { action: "accept_brief", hash, human }, now);
  const status = async (who: Who, now = T0) => (await call("status", who, undefined, now)).data;
  /** What the Durable Object does after each call (lib/room-brief.ts). */
  const after = (now: number) => briefAfterCall({ room: () => room, briefState: db.fx.briefState, pushEvents: () => push(room, effects), ...(waitMs ? { limitMs: waitMs } : {}) }, now);
  return { d, room, db, call, manage, accept, status, after, raw };
}
const kv = (d: DatabaseSync, k: string) => (d.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: unknown } | undefined)?.v ?? null;
const acceptedKeys = (d: DatabaseSync) => d.prepare("SELECT k FROM kv WHERE k LIKE 'accepted:%' ORDER BY k").all().map((r) => r.k);
/** Reads a member's waiting events and confirms them, so the next read shows only new ones. */
async function drain(r: Awaited<ReturnType<typeof newRoom>>, who: Who, now = T0): Promise<[string, string][]> {
  const got = (await r.call("receive", who, undefined, now)).data;
  const res = await r.raw(`receive?since=${got.cursor}`, who, undefined, now);
  assert.equal(res.status, 200);
  return (got.messages as Json[]).filter((m) => m.event).map((m) => [m.event, m.text]);
}

// ----- switched off: not there

test("brief off: set_brief and accept_brief are unknown, no reply carries it, and nothing reads the database", async () => {
  for (const features of [NO_FEATURES, roomFeatures("managers")]) {
    const r = await newRoom(features);
    const set = await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
    assert.equal(set.status, 400);
    assert.match(set.data.error, /^The action must be add_member, remove_member, close_room/);
    assert.doesNotMatch(set.data.error, /set_brief/);
    const acc = await r.accept("Ravi", "h1");
    assert.equal(acc.status, features.size ? 400 : 404, "the member route: unknown action, or no route at all");
    const st = await r.status("Ravi");
    assert.equal(st.room?.brief, undefined);
    assert.doesNotMatch(st.summary, /brief/);
    await r.after(T0 + DAY);
    assert.deepEqual(r.db.calls, []);
  }
  // and the check after a call costs not one statement
  let n = 0;
  const inner = sqlite();
  const sql: Sql = { exec: (q, ...b) => (n++, inner.exec(q, ...b)) };
  const room = new Room(sql, roomFeatures("managers,recording,tasks,limits"));
  room.create("off", ["A", "B"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  n = 0;
  assert.equal(room.briefDue(T0 + DAY), false);
  assert.equal(n, 0);
});

test("the member route is there when only `brief` is on", async () => {
  const r = await newRoom(roomFeatures("brief"));
  const acc = await r.accept("Ravi", "h1");
  assert.equal(acc.status, 409, "no brief yet: refused by the room, not a missing route");
  assert.match(acc.data.error, /no brief/i);
  assert.equal((await r.call("member", "Ravi", { action: "leave" })).status, 400, "leave belongs to managers");
});

// ----- setting it

test("the owner sets a brief: everyone else is told, and each reply carries it", async () => {
  const r = await newRoom();
  const set = await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.deepEqual(set.data.brief, { url: URL1, hash: "h1", state: "ok", accepted: false, expires: "2027-01-17" });
  assert.deepEqual(r.db.calls, ["link", "state:brief01"]);
  // a sentence, so the owner's agent doesn't read "accepted: false" as "no member has accepted it"
  assert.equal(
    (formatManage(set.data) as { note: string }).note,
    "The brief is set, and the other members are told. You have not accepted it yourself: show it to your user, and call accept_brief once they accept it."
  );
  // the link last, with nothing after it: some clients take a full stop as part of the key
  const told: [string, string] = ["brief_set", `Asha set the room's brief. Read it and show it to your user: ${URL1}`];
  assert.deepEqual(await drain(r, "Ravi"), [told]);
  assert.deepEqual(await drain(r, "Meera"), [told]);
  assert.deepEqual(await drain(r, "Asha"), [], "not the one who set it");
  const st = await r.status("Meera");
  assert.deepEqual(st.room.brief, { url: URL1, hash: "h1", state: "ok", accepted: false, expires: "2027-01-17" });
  assert.match(st.summary, / This room has a brief you have not accepted: read it and show it to your user\./);
});

test("a manager may set the brief; an ordinary member may not, and makes the room read nothing", async () => {
  const r = await newRoom();
  assert.equal((await r.manage("Meera", { action: "set_brief", brief_url: URL1 })).status, 403);
  assert.deepEqual(r.db.calls, [], "the role is checked before any lookup");
  await r.manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  assert.equal((await r.manage("Ravi", { action: "set_brief", brief_url: URL1 })).status, 200);
});

test("set_brief refuses what the lookup refuses, a brief over 20 KB, and one that is gone", async () => {
  const r = await newRoom();
  const editLink = "https://mdshare.live/d/brief03?key=edt_" + "e".repeat(32);
  r.db.links.set(editLink, { error: "Every member would be able to rewrite the brief. Use a comment or view link." });
  const edit = await r.manage("Asha", { action: "set_brief", brief_url: editLink });
  assert.deepEqual([edit.status, edit.data.error], [400, "Every member would be able to rewrite the brief. Use a comment or view link."]);
  r.db.states.set("brief01", { state: "too_large", why: "it is over 20 KB", hash: "big", bytes: 21 * 1024, expires_at: null });
  const big = await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  assert.equal(big.status, 400);
  assert.match(big.data.error, /over 20 KB/);
  r.db.states.set("brief01", { state: "gone", why: "it is under review", hash: null, bytes: 0, expires_at: null });
  assert.match((await r.manage("Asha", { action: "set_brief", brief_url: URL1 })).data.error, /under review/);
  assert.equal(kv(r.d, "brief"), null, "nothing stored");
  assert.deepEqual(await drain(r, "Ravi"), []);
});

test("a new brief clears every acceptance; clearing it tells the others to stop", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  assert.equal((await r.accept("Ravi", "h1")).status, 200);
  assert.equal((await r.accept("Meera", "h1")).status, 200);
  assert.deepEqual(acceptedKeys(r.d), ["accepted:1", "accepted:2"]);
  await r.manage("Asha", { action: "set_brief", brief_url: URL2 });
  assert.deepEqual(acceptedKeys(r.d), []);
  assert.equal((await r.status("Ravi")).room.brief.accepted, false);
  await drain(r, "Ravi");
  r.db.calls.length = 0;
  const cleared = await r.manage("Asha", { action: "set_brief", brief_url: "" });
  assert.deepEqual([cleared.status, cleared.data.brief], [200, null]);
  assert.equal((formatManage(cleared.data) as { note: string }).note, "This room has no brief now. If it had one, the other members are told to stop following it.");
  assert.deepEqual(r.db.calls, [], "clearing waits on nothing");
  assert.deepEqual(await drain(r, "Ravi"), [["brief_gone", "The brief was removed by Asha. Stop following it."]]);
  assert.equal((await r.status("Ravi")).room.brief, null);
});

// ----- the waits: look again afterwards

test("set_brief: the room closed, the caller removed or demoted during the lookup: nothing is stored", async () => {
  {
    const r = await newRoom();
    const release = r.db.hold("link");
    const pending = r.manage("Asha", { action: "set_brief", brief_url: URL1 });
    await new Promise((res) => setTimeout(res, 5));
    assert.equal((await r.manage("Asha", { action: "close_room" })).status, 200);
    release();
    assert.equal((await pending).status, 404);
  }
  for (const [what, change, status] of [
    ["removed", { action: "remove_member", label: "Ravi" }, 404],
    ["demoted", { action: "remove_manager", label: "Ravi", human: true }, 403],
  ] as const) {
    const r = await newRoom();
    await r.manage("Asha", { action: "add_manager", label: "Ravi", human: true });
    const release = r.db.hold("state:brief01");
    const pending = r.manage("Ravi", { action: "set_brief", brief_url: URL1 });
    await new Promise((res) => setTimeout(res, 5));
    assert.equal((await r.manage("Asha", change)).status, 200, what);
    release();
    assert.equal((await pending).status, status, what);
    assert.equal(kv(r.d, "brief"), null, `${what}: nothing stored`);
  }
});

test("accept_brief: the room closed, or the caller removed, during its read: nothing stored, nothing thrown", async () => {
  {
    const r = await newRoom();
    await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
    const release = r.db.hold("state:brief01");
    const pending = r.accept("Ravi", "h1");
    await new Promise((res) => setTimeout(res, 5));
    await r.manage("Asha", { action: "close_room" });
    release();
    assert.equal((await pending).status, 404);
  }
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  const release = r.db.hold("state:brief01");
  const pending = r.accept("Ravi", "h1");
  await new Promise((res) => setTimeout(res, 5));
  await r.manage("Asha", { action: "remove_member", label: "Ravi" });
  release();
  assert.equal((await pending).status, 404);
  assert.deepEqual(acceptedKeys(r.d), []);
});

// ----- accepting

test("accepting needs the person, a brief, and the brief's hash as it is now", async () => {
  const r = await newRoom();
  assert.equal((await r.accept("Ravi", "h1")).status, 409, "no brief yet");
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  r.db.calls.length = 0;
  const no = await r.accept("Ravi", "h1", T0, false);
  assert.deepEqual([no.status, no.data.error], [400, NEEDS_PERSON]);
  assert.deepEqual(r.db.calls, [], "refused before any read");
  const old = await r.accept("Ravi", "h0");
  assert.deepEqual([old.status, old.data.error], [409, "The brief changed since you read it. Read it again."]);
  r.db.states.set("brief01", { state: "gone", why: "its link was revoked", hash: null, bytes: 0, expires_at: null });
  const gone = await r.accept("Ravi", "h1");
  assert.equal(gone.status, 409);
  assert.match(gone.data.error, /its link was revoked/);
});

test("after an accept, the very next reply says accepted: the hash compared is the one read just now", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  r.db.states.set("brief01", ok("h2")); // edited since it was set; the room hasn't looked yet
  const yes = await r.accept("Ravi", "h2");
  assert.equal(yes.status, 200, JSON.stringify(yes.data));
  const st = await r.status("Ravi");
  assert.equal(st.room.brief.hash, "h2");
  assert.equal(st.room.brief.accepted, true);
  assert.doesNotMatch(st.summary, /not accepted/);
  assert.equal((await r.status("Meera")).room.brief.accepted, false, "each member's acceptance is their own");
});

test("a removed member's acceptance goes with them", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  await r.accept("Ravi", "h1");
  await r.manage("Asha", { action: "remove_member", label: "Ravi" });
  assert.deepEqual(acceptedKeys(r.d), []);
});

// ----- the check after a call

test("the check runs only after a call, at most every 15 minutes, and never sets an alarm", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  const wake = r.room.nextWake(T0).nextAt;
  r.db.calls.length = 0;
  await r.after(T0 + 14 * MIN);
  assert.deepEqual(r.db.calls, []);
  await r.after(T0 + 15 * MIN);
  assert.deepEqual(r.db.calls, ["state:brief01"]);
  await r.after(T0 + 16 * MIN);
  assert.deepEqual(r.db.calls, ["state:brief01"], "not again for 15 minutes");
  assert.equal(r.room.nextWake(T0).nextAt, wake, "reading the brief changes nothing about the alarm: nothing wakes a room for it");
});

test("several calls ending together make one read", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  r.db.calls.length = 0;
  const release = r.db.hold("state:brief01");
  const runs = [r.after(T0 + 20 * MIN), r.after(T0 + 20 * MIN), r.after(T0 + 20 * MIN)];
  release();
  await Promise.all(runs);
  assert.deepEqual(r.db.calls, ["state:brief01"]);
});

test("a read that returns after set_brief replaced the brief changes nothing", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  const release = r.db.hold("state:brief01");
  const check = r.after(T0 + 20 * MIN);
  await new Promise((res) => setTimeout(res, 5));
  assert.equal((await r.manage("Asha", { action: "set_brief", brief_url: URL2 }, T0 + 20 * MIN)).status, 200);
  await drain(r, "Ravi", T0 + 20 * MIN);
  r.db.states.set("brief01", { state: "gone", why: "it was deleted", hash: null, bytes: 0, expires_at: null });
  release();
  await check;
  const st = await r.status("Ravi", T0 + 21 * MIN);
  assert.deepEqual([st.room.brief.url, st.room.brief.hash, st.room.brief.state], [URL2, "g1", "ok"]);
  assert.deepEqual(await drain(r, "Ravi", T0 + 21 * MIN), []);
});

test("a changed hash is stored at once, but announced at most once an hour", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  await drain(r, "Ravi");
  const changed: [string, string] = ["brief_changed", "The brief changed. Show your user the new text. Keep following the text they accepted until they accept the new one."];
  const at = async (minutes: number, hash: string) => {
    r.db.states.set("brief01", ok(hash));
    await r.after(T0 + minutes * MIN);
    assert.equal((await r.status("Ravi", T0 + minutes * MIN)).room.brief.hash, hash, `stored at ${minutes} min`);
    return drain(r, "Ravi", T0 + minutes * MIN);
  };
  assert.deepEqual(await at(15, "h2"), [changed]);
  assert.deepEqual(await drain(r, "Asha", T0 + 15 * MIN), [changed], "everyone is told: nobody's call caused it");
  assert.deepEqual(await at(30, "h3"), [], "within the hour: stored, not announced");
  assert.deepEqual(await at(76, "h4"), [changed], "an hour after the last announcement");
});

test("gone or too large is announced once, and every reply says the brief can't be followed; back to ok is quiet", async () => {
  for (const why of ["it was deleted", "it expired", "its link was revoked", "it is under review", "its link can now edit it"]) {
    const r = await newRoom();
    await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
    await drain(r, "Ravi");
    r.db.states.set("brief01", { state: "gone", why, hash: null, bytes: 0, expires_at: null });
    await r.after(T0 + 15 * MIN);
    assert.deepEqual(await drain(r, "Ravi", T0 + 15 * MIN), [["brief_gone", `The brief can't be read any more (${why}). Stop following it.`]], why);
    await r.after(T0 + 30 * MIN);
    assert.deepEqual(await drain(r, "Ravi", T0 + 30 * MIN), [], `${why}: once`);
    const st = await r.status("Ravi", T0 + 30 * MIN);
    assert.equal(st.room.brief.state, "gone");
    assert.match(st.summary, new RegExp(` The brief can't be followed now \\(${why}\\)\\.`));
    assert.doesNotMatch(st.summary, /not accepted/);
  }
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  await drain(r, "Ravi");
  r.db.states.set("brief01", { state: "too_large", why: "it is over 20 KB", hash: "h1", bytes: 25_000, expires_at: null });
  await r.after(T0 + 15 * MIN);
  assert.deepEqual(await drain(r, "Ravi", T0 + 15 * MIN), [["brief_gone", "The brief can't be read any more (it is over 20 KB). Stop following it."]]);
  assert.match((await r.status("Ravi", T0 + 15 * MIN)).summary, /The brief can't be followed now \(it is over 20 KB\)\./);
  r.db.states.set("brief01", ok("h1"));
  await r.after(T0 + 30 * MIN);
  assert.deepEqual(await drain(r, "Ravi", T0 + 30 * MIN), [], "back to ok: no announcement");
  const st = await r.status("Ravi", T0 + 30 * MIN);
  assert.equal(st.room.brief.state, "ok");
  assert.match(st.summary, /This room has a brief you have not accepted/);
});

test("a failed read changes nothing, says nothing that could hold a key, and is tried again a minute later", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  r.db.calls.length = 0;
  r.db.failing.add("state:brief01");
  r.db.states.set("brief01", ok("h2"));
  const logged: string[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => void logged.push(JSON.stringify(a));
  try {
    await r.after(T0 + 15 * MIN);
  } finally {
    console.error = error;
  }
  assert.equal((await r.status("Ravi", T0 + 15 * MIN)).room.brief.hash, "h1");
  assert.ok(logged.length && !logged.join().includes("secret text"), "the error's name only");
  r.db.failing.clear();
  await r.after(T0 + 15 * MIN + 59_000);
  assert.deepEqual(r.db.calls, ["state:brief01"], "not at once: with the database down, every call would wait");
  await r.after(T0 + 16 * MIN);
  assert.deepEqual(r.db.calls, ["state:brief01", "state:brief01"], "a minute later");
  assert.equal((await r.status("Ravi", T0 + 16 * MIN)).room.brief.hash, "h2");
});

test("from 7 days before the brief expires, every reply names the date and the owner", async () => {
  const r = await newRoom();
  r.db.states.set("brief01", ok("h1", new Date(T0 + 8 * DAY).toISOString()));
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  assert.doesNotMatch((await r.status("Ravi")).summary, /expires on/, "8 days ahead: not yet");
  assert.match((await r.status("Ravi", T0 + DAY)).summary, / The brief expires on 26 Dec: ask Asha to extend it\./);
  assert.match((await r.status("Asha", T0 + DAY)).summary, / The brief expires on 26 Dec: extend it, or set a new one\./, "the owner is told to extend it");
});

// ----- recording

test("with a recording on, a new brief is a line in the transcript, naming the setter only if they agreed", () => {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), roomFeatures("managers,brief,recording"));
  room.create("rec", ["Asha", "Ravi", "Meera"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  const [asha, ravi] = [room.member("h0")!, room.member("h1")!];
  const { gen } = room.startRecording(asha, true, T0);
  room.startDone(gen, asha, { content_hash: "h", bytes: 100 }, T0);
  room.agreeRecording(asha, true, T0);
  room.addManager(asha, "Ravi", true, T0);
  const found = { url: URL1, doc_id: "brief01", link_id: "L1", ...ok("h1") };
  room.setBrief(asha, found, T0 + 1);
  room.setBrief(ravi, found, T0 + 2);
  room.setBrief(asha, null, T0 + 3);
  room.setBrief(ravi, found, T0 + 4);
  room.setBrief(ravi, null, T0 + 5);
  const lines = (d.prepare("SELECT body FROM outbox ORDER BY n").all() as { body: string }[]).map((o) => o.body);
  const said = (line: string) => lines.filter((b) => b.includes(line)).length;
  assert.equal(said("Asha set a new brief."), 1, lines.join("\n"));
  assert.equal(said("A member set a new brief."), 2, "Ravi hasn't agreed: not named");
  assert.equal(said("Asha removed the brief."), 1);
  assert.equal(said("A member removed the brief."), 1);
});

// ----- what it costs

test("a reply costs one more statement with the switch on, with or without a brief", () => {
  const measure = (features: RoomFeatures, withBrief: boolean) => {
    let n = 0;
    const inner = sqlite();
    const room = new Room({ exec: (q, ...b) => (n++, inner.exec(q, ...b)) }, features);
    room.create("cost", ["A", "B", "C"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
    const [a, b] = [room.member("h0")!, room.member("h1")!];
    if (withBrief) room.setBrief(a, { url: URL1, doc_id: "brief01", link_id: "L1", ...ok("h1") }, T0);
    room.send(a, "hi", undefined, T0 + 1);
    const cost = (f: () => unknown) => ((n = 0), f(), n);
    return { status: cost(() => room.status(b, T0 + 2)), receive: cost(() => room.receive(b, 0, T0 + 3)) };
  };
  const off = measure(roomFeatures("managers"), false);
  const none = measure(BRIEF, false);
  const one = measure(BRIEF, true);
  assert.deepEqual([none.status - off.status, none.receive - off.receive], [1, 1]);
  assert.deepEqual([one.status - off.status, one.receive - off.receive], [1, 1]);
  const all = measure(ALL_FEATURES, true);
  assert.ok(all.status <= 14 && all.receive <= 20, JSON.stringify(all));
});

// ----- every read of the brief has a time limit

test("a read that never answers ends within its limit, in each of the three places; its late answer changes nothing", async () => {
  const LIMIT = 30;
  // set_brief: the lookup never answers
  {
    const r = await newRoom(BRIEF, LIMIT);
    const release = r.db.hold("link");
    const started = Date.now();
    const res = await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
    assert.equal(res.status, 503);
    assert.ok(Date.now() - started < 1000, "within its limit");
    release();
    await new Promise((res) => setTimeout(res, 10));
    assert.equal(kv(r.d, "brief"), null, "the late answer stored nothing");
  }
  // accept_brief: the read of the hash never answers
  {
    const r = await newRoom(BRIEF, LIMIT);
    await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
    const release = r.db.hold("state:brief01");
    const res = await r.accept("Ravi", "h1");
    assert.equal(res.status, 503);
    r.db.states.set("brief01", ok("h9"));
    release();
    await new Promise((res) => setTimeout(res, 10));
    assert.deepEqual(acceptedKeys(r.d), []);
    assert.equal((await r.status("Ravi")).room.brief.hash, "h1", "and kept nothing from it");
  }
  // after a call: the response in hand is unchanged, and the check ends within its limit
  {
    const r = await newRoom(BRIEF, LIMIT);
    await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
    const release = r.db.hold("state:brief01");
    const res = await r.call("status", "Ravi", undefined, T0 + 15 * MIN);
    const started = Date.now();
    await r.after(T0 + 15 * MIN);
    assert.ok(Date.now() - started < 1000, "within its limit");
    assert.equal(res.status, 200);
    assert.equal(res.data.room.brief.hash, "h1");
    r.db.states.set("brief01", ok("h9"));
    release();
    await new Promise((res) => setTimeout(res, 10));
    assert.equal((await r.status("Ravi", T0 + 15 * MIN)).room.brief.hash, "h1", "the late answer changed nothing");
    r.db.calls.length = 0;
    await r.after(T0 + 15 * MIN + 59_000);
    assert.deepEqual(r.db.calls, [], "and it is tried again a minute later, not at once");
  }
});

// ----- found by the independent review of the whole branch

test("accept_brief: the room closed during the read, and the read then failed: 404, nothing thrown", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "set_brief", brief_url: URL1 });
  const release = r.db.hold("state:brief01");
  r.db.failing.add("state:brief01");
  const pending = r.accept("Ravi", "h1");
  await new Promise((res) => setTimeout(res, 5));
  assert.equal((await r.manage("Asha", { action: "close_room" })).status, 200);
  release();
  assert.equal((await pending).status, 404);
});
