import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, RoomError, ROOM, parseCreate, roomUrl, roomInvite, type Sql } from "./room.ts";

// The Durable Object's SQL API (ctx.storage.sql.exec(...).toArray()) over real SQLite.
function sqlite(): Sql {
  const d = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...b: unknown[]) {
      // exec() runs a script (the schema); prepare() runs one statement with bindings
      if (b.length === 0 && query.trim().split(";").filter((s) => s.trim()).length > 1) {
        d.exec(query);
        return { toArray: () => [] };
      }
      const rows = d.prepare(query).all(...(b as never[]));
      return { toArray: () => rows };
    },
  };
}

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);

function room(members = ["Sathya", "Ravi"], ttlMs = ROOM.ttlDefaultMs) {
  const r = new Room(sqlite());
  r.create("room1", members.map((label, i) => ({ label, keyHash: `h${i}` })), ttlMs, T0);
  return r;
}

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof RoomError);
    return e;
  }
  assert.fail("expected a RoomError");
};

test("a member is found by key hash; an unknown key is not", () => {
  const r = room();
  assert.deepEqual(r.member("h1"), { idx: 1, label: "Ravi" });
  assert.equal(r.member("nope"), null);
});

test("an unknown room has no tables until it is created", () => {
  const r = new Room(sqlite());
  assert.equal(r.exists(), false);
  r.create("room1", [{ label: "A", keyHash: "a" }, { label: "B", keyHash: "b" }], H, T0);
  assert.equal(r.exists(), true);
});

test("a room is created once", () => {
  const r = room();
  assert.equal(errorOf(() => r.create("room1", [{ label: "A", keyHash: "x" }, { label: "B", keyHash: "y" }], H, T0)).status, 409);
});

test("a message reaches the other member, marked with its sender, oldest first", () => {
  const r = room(["Sathya", "Ravi", "Asha"]);
  const s = r.member("h0")!;
  r.send(s, "first", undefined, T0);
  r.send(s, "second", ["ravi"], T0 + 1000);
  const got = r.receive(r.member("h1")!, 0, T0 + 2000);
  assert.deepEqual(got.messages.map((m) => [m.from, m.text]), [["Sathya", "first"], ["Sathya", "second"]]);
  assert.equal(got.cursor, got.messages[1].seq);
  // Asha only gets the message sent to everyone
  assert.deepEqual(r.receive(r.member("h2")!, 0, T0 + 2000).messages.map((m) => m.text), ["first"]);
  // the sender doesn't get its own messages back
  assert.deepEqual(r.receive(s, 0, T0 + 2000).messages, []);
});

test("messages come back until confirmed with since, then are deleted once every recipient confirmed", () => {
  const r = room(["Sathya", "Ravi", "Asha"]);
  const [s, ravi, asha] = ["h0", "h1", "h2"].map((h) => r.member(h)!);
  const { seq } = r.send(s, "hello", undefined, T0);
  assert.equal(r.receive(ravi, 0, T0).messages.length, 1);
  assert.equal(r.receive(ravi, 0, T0).messages.length, 1, "not confirmed yet: delivered again");
  assert.equal(r.receive(ravi, seq, T0).messages.length, 0, "confirmed");
  assert.equal(r.pendingCount(), 1, "Asha hasn't confirmed");
  r.receive(asha, seq, T0);
  assert.equal(r.pendingCount(), 0, "kept only until everyone confirmed");
});

test("send checks text, recipients and the waiting cap", () => {
  const r = room(["Sathya", "Ravi"]);
  const s = r.member("h0")!;
  assert.equal(errorOf(() => r.send(s, "  ", undefined, T0)).status, 400);
  assert.equal(errorOf(() => r.send(s, "x".repeat(ROOM.textMaxBytes + 1), undefined, T0)).status, 413);
  assert.equal(errorOf(() => r.send(s, "hi", ["Nobody"], T0)).status, 400);
  assert.equal(errorOf(() => r.send(s, "hi", ["Sathya"], T0)).status, 400, "not to yourself");
  for (let i = 0; i < ROOM.maxPending; i++) r.send(s, `m${i}`, undefined, T0);
  assert.equal(errorOf(() => r.send(s, "one too many", undefined, T0)).status, 429);
});

test("receive hands out at most one batch and says there is more", () => {
  const r = room();
  const s = r.member("h0")!;
  for (let i = 0; i < ROOM.receiveBatch + 5; i++) r.send(s, `m${i}`, undefined, T0);
  const first = r.receive(r.member("h1")!, 0, T0);
  assert.equal(first.messages.length, ROOM.receiveBatch);
  assert.equal(first.has_more, true);
  const rest = r.receive(r.member("h1")!, first.cursor, T0);
  assert.equal(rest.messages.length, 5);
  assert.equal(rest.has_more, false);
});

test("an unread message expires after the lifetime and its sender is told once confirmed", () => {
  const r = room(["Sathya", "Ravi"], 2 * H);
  const s = r.member("h0")!;
  const { seq } = r.send(s, "anyone?", undefined, T0);
  r.sweep(T0 + 2 * H + 1);
  assert.equal(r.pendingCount(), 0);
  const told = r.receive(s, 0, T0 + 2 * H + 2);
  assert.deepEqual(told.expired, [{ seq, unread_by: ["Ravi"] }]);
  assert.equal(r.receive(s, 0, T0 + 2 * H + 3).expired.length, 1, "until confirmed");
  assert.equal(r.receive(s, told.cursor, T0 + 2 * H + 4).expired.length, 0);
  assert.deepEqual(r.receive(r.member("h1")!, 0, T0 + 2 * H + 5).messages, [], "Ravi never gets it");
});

test("members are live, async or away by when they last checked in", () => {
  const r = room(["Sathya", "Ravi", "Asha"], 24 * H);
  r.receive(r.member("h1")!, 0, T0);
  const st = r.status(r.member("h0")!, T0 + 60_000).members;
  assert.deepEqual(st.map((m) => [m.label, m.state, m.you ?? false]), [
    ["Sathya", "live", true],
    ["Ravi", "live", false],
    ["Asha", "async", false],
  ]);
  assert.equal(st[2].last_seen, null);
  const later = r.status(r.member("h0")!, T0 + 25 * H).members;
  assert.equal(later[1].state, "away");
  assert.equal(later[1].last_seen, new Date(T0).toISOString());
});

test("a room nobody else checks for a whole lifetime refuses new messages", () => {
  const r = room(["Sathya", "Ravi"], 2 * H);
  const s = r.member("h0")!;
  r.send(s, "ok while new", undefined, T0 + H);
  assert.equal(errorOf(() => r.send(s, "too late", undefined, T0 + 3 * H)).status, 409);
  r.receive(r.member("h1")!, 0, T0 + 3 * H);
  assert.equal(r.send(s, "Ravi is back", undefined, T0 + 3 * H + 1).seq > 0, true);
});

test("sweep says when to wake next, and deletes the room a grace period after it went quiet", () => {
  const r = room(["Sathya", "Ravi"], 2 * H);
  r.send(r.member("h0")!, "hi", undefined, T0);
  assert.deepEqual(r.sweep(T0), { deleteAll: false, nextAt: T0 + 2 * H });
  assert.deepEqual(r.sweep(T0 + 2 * H + 1), { deleteAll: false, nextAt: T0 + 2 * H + ROOM.graceMs });
  assert.deepEqual(r.sweep(T0 + 2 * H + ROOM.graceMs + 1), { deleteAll: true, nextAt: null });
});

test("message sequence numbers never repeat, even after deletions", () => {
  const r = room();
  const s = r.member("h0")!;
  const a = r.send(s, "a", undefined, T0).seq;
  r.receive(r.member("h1")!, a, T0);
  assert.ok(r.send(s, "b", undefined, T0).seq > a);
});

test("parseCreate checks members and lifetime", () => {
  assert.deepEqual(parseCreate({ members: [" Sathya ", "Ravi"] }), { labels: ["Sathya", "Ravi"], ttlMs: ROOM.ttlDefaultMs });
  assert.deepEqual(parseCreate({ members: ["A", "B"], message_ttl_hours: 48 }), { labels: ["A", "B"], ttlMs: 48 * H });
  for (const bad of [
    {},
    { members: ["solo"] },
    { members: Array.from({ length: ROOM.maxMembers + 1 }, (_, i) => `m${i}`) },
    { members: ["Ravi", "ravi"] },
    { members: ["A", ""] },
    { members: ["A", "x".repeat(ROOM.labelMax + 1)] },
    { members: ["A", "B"], message_ttl_hours: 0.5 },
    { members: ["A", "B"], message_ttl_hours: 24 * 8 },
  ]) {
    assert.ok("error" in parseCreate(bad), JSON.stringify(bad));
  }
});

test("a member's link and invite", () => {
  const url = roomUrl("abc123XYZ0", "mbr_k");
  assert.equal(url, "https://agents.mdshare.live/r/abc123XYZ0?key=mbr_k");
  const invite = roomInvite("Ravi", "Sathya", url);
  assert.ok(invite.includes(url));
  assert.ok(invite.startsWith("Ravi, Sathya invited your AI agent"));
  for (const client of ["Claude", "ChatGPT", "Codex"]) assert.ok(invite.includes(client), client);
  assert.ok(invite.includes("https://mdshare.live/mcp"));
});
