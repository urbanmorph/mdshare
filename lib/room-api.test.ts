import { test } from "node:test";
import assert from "node:assert/strict";
import { Room } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";

const T0 = Date.UTC(2026, 11, 12, 9);
let n = 0;

async function newRoom(effects?: Effects) {
  const room = new Room(sqlite());
  const id = `r${++n}`;
  const keys = ["mbr_host", "mbr_ravi"];
  const members = await Promise.all(keys.map(async (k, i) => ({ label: ["Sathya", "Ravi"][i], key_hash: await hashToken(k) })));
  const res = await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 3_600_000, members }) }), T0);
  assert.equal(res.status, 201);
  const call = (action: string, key: string | null, init: { body?: unknown; query?: string; client?: string } = {}, now = T0) =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}${init.query ?? ""}`, {
        method: init.body === undefined ? "GET" : "POST",
        headers: { ...(key ? { "x-room-key": key } : {}), ...(init.client ? { "x-room-client": init.client } : {}) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
      now,
      effects
    );
  return { room, id, call };
}

test("send and receive through the handler, keyed by the member's key", async () => {
  const { call } = await newRoom();
  const sent = await call("send", "mbr_host", { body: { text: "hello", to: ["Ravi"] } });
  assert.equal(sent.status, 201);
  const { seq, to } = (await sent.json()) as { seq: number; to: string[] };
  assert.deepEqual(to, ["Ravi"]);
  const got = (await (await call("receive", "mbr_ravi")).json()) as { messages: { seq: number; from: string; text: string }[]; cursor: number };
  assert.deepEqual(got.messages.map((m) => [m.seq, m.from, m.text]), [[seq, "Sathya", "hello"]]);
  const after = (await (await call("receive", "mbr_ravi", { query: `?since=${got.cursor}` })).json()) as { messages: unknown[] };
  assert.equal(after.messages.length, 0);
});

test("status lists the members", async () => {
  const { call } = await newRoom();
  const st = (await (await call("status", "mbr_ravi")).json()) as { members: { label: string; you?: true }[]; message_ttl_hours: number };
  assert.equal(st.message_ttl_hours, 1);
  assert.deepEqual(st.members.map((m) => [m.label, m.you ?? false]), [["Sathya", false], ["Ravi", true]]);
});

test("a missing or wrong key is a 404, like a document's", async () => {
  const { call } = await newRoom();
  assert.equal((await call("receive", null)).status, 404);
  assert.equal((await call("receive", "mbr_wrong")).status, 404);
});

test("an unknown room is a 404 and gets no tables", async () => {
  const room = new Room(sqlite());
  const res = await roomRequest(room, "nope", new Request("https://room/receive", { headers: { "x-room-key": "mbr_x" } }), T0);
  assert.equal(res.status, 404);
  assert.equal(room.exists(), false);
});

test("room errors keep their status; bad input is a 400", async () => {
  const { call } = await newRoom();
  assert.equal((await call("send", "mbr_host", { body: { text: "" } })).status, 400);
  assert.equal((await call("send", "mbr_host", { body: { text: "hi", to: "Ravi" } })).status, 400, "to must be a list");
  assert.equal((await call("receive", "mbr_host", { query: "?since=abc" })).status, 400);
  assert.equal((await call("nonsense", "mbr_host")).status, 404);
});

test("each member is rate limited on sends", async () => {
  const { call } = await newRoom();
  let last = 0;
  for (let i = 0; i < 31; i++) last = (await call("send", "mbr_host", { body: { text: `m${i}`, human: true } })).status;
  assert.equal(last, 429);
  assert.equal((await call("send", "mbr_ravi", { body: { text: "still fine" } })).status, 201, "per member, not per room");
});

test("expired messages are dropped before the next call, without waiting for the alarm", async () => {
  const { call } = await newRoom();
  await call("send", "mbr_host", { body: { text: "anyone?" } });
  const late = T0 + 3_600_000 + 1;
  const got = (await (await call("receive", "mbr_ravi", {}, late)).json()) as { messages: unknown[] };
  assert.equal(got.messages.length, 0);
  const told = (await (await call("receive", "mbr_host", {}, late)).json()) as { expired: { unread_by: string[] }[] };
  assert.deepEqual(told.expired.map((e) => e.unread_by), [["Ravi"]]);
});

test("send takes human, and the hop limit is a 409 that says how to go on", async () => {
  const { call } = await newRoom();
  assert.equal((await call("send", "mbr_host", { body: { text: "hi", human: "yes" } })).status, 400);
  for (let i = 0; i < 20; i++) {
    const who = i % 2 ? "mbr_ravi" : "mbr_host";
    assert.equal((await call("send", who, { body: { text: `m${i}` } })).status, 201);
    await call("receive", who === "mbr_host" ? "mbr_ravi" : "mbr_host", { query: "?since=1000" });
  }
  const stopped = await call("send", "mbr_host", { body: { text: "loop" } });
  assert.equal(stopped.status, 409);
  assert.match(((await stopped.json()) as { error: string }).error, /human: true/);
  assert.equal((await call("send", "mbr_host", { body: { text: "approved", human: true } })).status, 201);
});

test("host actions: add (with a link and invite), remove, set the document, close", async () => {
  const log: string[] = [];
  const { call, id, room } = await newRoom({
    delivered: (seq) => log.push(`delivered ${seq}`),
    removed: (idx) => log.push(`removed ${idx}`),
    closed: async () => void log.push("closed"),
  });
  const manage = (key: string, body: unknown) => call("manage", key, { body });
  assert.equal((await manage("mbr_ravi", { action: "close_room" })).status, 403);
  assert.equal((await manage("mbr_host", { action: "explode" })).status, 400);

  const added = await manage("mbr_host", { action: "add_member", label: "Asha", key: "mbr_asha" });
  assert.equal(added.status, 201);
  const a = (await added.json()) as { added: string; url: string; invite: string };
  assert.equal(a.added, "Asha");
  assert.equal(a.url, `https://agents.mdshare.live/r/${id}?key=mbr_asha`);
  assert.match(a.invite, /^Asha, Sathya invited/);
  assert.equal((await call("status", "mbr_asha")).status, 200, "the new link works");

  const doc = "https://mdshare.live/d/abcdef1234?key=viw_0123456789abcdefXYZ";
  assert.equal((await manage("mbr_host", { action: "set_doc", doc_url: doc.replace("viw_", "adm_") })).status, 400);
  assert.deepEqual(await (await manage("mbr_host", { action: "set_doc", doc_url: doc })).json(), { doc_url: doc });
  assert.equal(((await (await call("receive", "mbr_asha")).json()) as { doc_url: string }).doc_url, doc);

  await call("send", "mbr_host", { body: { text: "hi" } });
  assert.deepEqual(await (await manage("mbr_host", { action: "remove_member", label: "Ravi" })).json(), { removed: "Ravi" });
  assert.equal((await call("receive", "mbr_ravi")).status, 404, "the removed link stops working");
  assert.deepEqual(await (await manage("mbr_host", { action: "close_room" })).json(), { closed: true });
  assert.deepEqual(log, ["delivered 1", "removed 1", "closed"]);
  assert.ok(room.exists(), "deleting the storage is the Durable Object's job");
});

test("each call is counted by app, and throttled calls are counted", async () => {
  const { call, room } = await newRoom();
  await call("status", "mbr_host", { client: "chatgpt" });
  await call("status", "mbr_host", { client: "antigravity" });
  await call("status", "mbr_host", { client: "gemini" });
  await call("status", "mbr_host", { client: "opencode" });
  await call("status", "mbr_host", { client: "made-up" });
  await call("status", "mbr_host");
  for (let i = 0; i < 61; i++) await call("receive", "mbr_ravi", { client: "claude" });
  const stats = room.takeStats();
  assert.equal(stats.room_calls_chatgpt, 1);
  assert.equal(stats.room_calls_antigravity, 1);
  assert.equal(stats.room_calls_gemini, 1);
  assert.equal(stats.room_calls_opencode, 1);
  assert.equal(stats.room_calls_other, 2, "unknown names count as other");
  assert.equal(stats.room_calls_claude, 60);
  assert.equal(stats.room_throttled, 1);
});

test("set_doc checks the document only for the room's creator, after the creator check", async () => {
  const checked: string[] = [];
  const effects = {
    delivered() {}, removed() {}, closed: async () => {},
    checkDoc: async (url: string) => (checked.push(url), url.includes("gone") ? "That document link doesn't open a document" : null),
  };
  const { call } = await newRoom(effects);
  const doc = "https://mdshare.live/d/abcdef1234?key=viw_0123456789abcdefXYZ";
  assert.equal((await call("manage", "mbr_ravi", { body: { action: "set_doc", doc_url: doc } })).status, 403);
  assert.deepEqual(checked, [], "a non-creator never causes a document lookup");
  const gone = await call("manage", "mbr_host", { body: { action: "set_doc", doc_url: doc.replace("abcdef1234", "gone123456") } });
  assert.equal(gone.status, 400);
  assert.match(((await gone.json()) as { error: string }).error, /doesn't open a document/);
  assert.equal((await call("manage", "mbr_host", { body: { action: "set_doc", doc_url: doc } })).status, 200);
  assert.equal(checked.length, 2);
});

test("set_doc: if the room is closed while the document is being checked, the answer is 404, not a crash", async () => {
  let roomRef: Room | null = null;
  const effects = {
    delivered() {}, removed() {}, closed: async () => {},
    checkDoc: async () => {
      // another request closes the room while this one waits on D1
      (roomRef as unknown as { sql: { exec(q: string): unknown } }).sql.exec("DROP TABLE members");
      return null;
    },
  };
  const { call, room } = await newRoom(effects);
  roomRef = room;
  const res = await call("manage", "mbr_host", { body: { action: "set_doc", doc_url: "https://mdshare.live/d/abcdef1234?key=viw_0123456789abcdefXYZ" } });
  assert.equal(res.status, 404);
});

test("the same link from two apps: the room notices, and tells that member", async () => {
  const { call } = await newRoom();
  await call("status", "mbr_host", { client: "antigravity" });
  const res = await call("receive", "mbr_host", { client: "codex" });
  const body = (await res.json()) as { summary: string };
  assert.match(body.summary, /two apps \(Antigravity and Codex\)/);
});

// wait: "send this and wait for their reply" in apps that can't watch a room after their turn ends.
// The Durable Object holds the request until a message is delivered to this member, or a time limit.
type Got = { messages: { text: string }[]; cursor: number; waited_ms?: number };

test("wait: messages already waiting come back at once, without waiting", async () => {
  let waited = false;
  const { call } = await newRoom({ delivered() {}, removed() {}, closed: async () => {}, waitFor: async () => ((waited = true), 0) });
  await call("send", "mbr_host", { body: { text: "already here" } });
  const got = (await (await call("wait", "mbr_ravi")).json()) as Got;
  assert.deepEqual(got.messages.map((m) => m.text), ["already here"]);
  assert.equal(waited, false);
});

test("wait: nothing yet, so it waits for this member; a message sent meanwhile comes back", async () => {
  const r = {} as { call: Awaited<ReturnType<typeof newRoom>>["call"] }; // set below; used while waiting
  const asked: [number, number][] = [];
  const effects: Effects = {
    delivered() {},
    removed() {},
    closed: async () => {},
    waitFor: async (idx, ms) => {
      asked.push([idx, ms]);
      await r.call("send", "mbr_host", { body: { text: "your reply" } }); // arrives while waiting
      return 1500;
    },
  };
  r.call = (await newRoom(effects)).call;
  const got = (await (await r.call("wait", "mbr_ravi", { query: "?seconds=20" })).json()) as Got;
  assert.deepEqual(asked, [[1, 20_000]], "Ravi (idx 1), for the seconds asked");
  assert.deepEqual(got.messages.map((m) => m.text), ["your reply"]);
  assert.equal(got.waited_ms, 1500);
});

test("wait: times out with nothing; seconds are capped at 40; since confirms first, like receive", async () => {
  const asked: number[] = [];
  const { call } = await newRoom({ delivered() {}, removed() {}, closed: async () => {}, waitFor: async (_i, ms) => (asked.push(ms), ms) });
  const sent = (await (await call("send", "mbr_host", { body: { text: "old" } })).json()) as { seq: number };
  await call("receive", "mbr_ravi"); // handed the old one, so the wait's since can confirm it
  const got = (await (await call("wait", "mbr_ravi", { query: `?since=${sent.seq}&seconds=600` })).json()) as Got;
  assert.deepEqual(got.messages, [], "the old one was confirmed, nothing new came");
  assert.deepEqual(asked, [40_000]);
  assert.equal((await call("wait", "mbr_ravi", { query: "?seconds=abc" })).status, 400);
});

test("wait: with no way to wait (no Durable Object), it answers at once", async () => {
  const { call } = await newRoom();
  const got = (await (await call("wait", "mbr_ravi")).json()) as Got;
  assert.deepEqual(got.messages, []);
});

test("wait: a member removed while waiting gets 'not found', not a reply", async () => {
  const r = {} as { call: Awaited<ReturnType<typeof newRoom>>["call"] };
  r.call = (
    await newRoom({
      delivered() {},
      removed() {},
      closed: async () => {},
      waitFor: async () => {
        await r.call("manage", "mbr_host", { body: { action: "remove_member", label: "Ravi" } });
        return null; // the Durable Object wakes a removed member's wait with null
      },
    })
  ).call;
  assert.equal((await r.call("wait", "mbr_ravi")).status, 404);
});

test("wait: the room closed while waiting answers 'not found'", async () => {
  const { call } = await newRoom({ delivered() {}, removed() {}, closed: async () => {}, waitFor: async () => null });
  assert.equal((await call("wait", "mbr_ravi")).status, 404);
});

test("check: says whether a link opens the room, and leaves no trace (the invite page)", async () => {
  const { room, call } = await newRoom();
  const before = JSON.stringify(room.peekStats());
  assert.equal((await call("check", "mbr_ravi", { client: "claude-code" })).status, 200);
  assert.equal((await call("check", "mbr_nobody")).status, 404, "a wrong key");
  assert.equal((await call("check", null)).status, 404, "no key");
  // nothing recorded: no usage count, no app, and Ravi still hasn't been seen
  assert.equal(JSON.stringify(room.peekStats()), before);
  const status = (await (await call("status", "mbr_host")).json()) as { members: { label: string; last_seen: string | null }[] };
  assert.equal(status.members.find((m) => m.label === "Ravi")!.last_seen, null);
});

test("check on a room that doesn't exist is a 404, like every other call", async () => {
  const res = await roomRequest(new Room(sqlite()), "nope", new Request("https://room/check", { headers: { "x-room-key": "mbr_x" } }), T0);
  assert.equal(res.status, 404);
});

test("each room keeps an anonymous summary: apps, the conversation, limits and errors", async () => {
  const { room, id, call } = await newRoom();
  await call("status", "mbr_host", { client: "claude_code" }, T0);
  await call("receive", "mbr_ravi", { client: "codex" }, T0 + 1_000);
  assert.equal((await call("send", "mbr_host", { body: { text: "hello" }, client: "claude_code" }, T0 + 60_000)).status, 201);
  assert.equal((await call("send", "mbr_ravi", { body: { text: "hi back" }, client: "codex" }, T0 + 120_000)).status, 201);
  assert.equal((await call("send", "mbr_host", { body: { text: "x".repeat(9_000) }, client: "claude_code" }, T0 + 130_000)).status, 413);
  assert.equal((await call("send", "mbr_ravi", { body: { text: "to nobody", to: ["Nobody"] }, client: "codex" }, T0 + 140_000)).status, 400);
  assert.equal((await call("status", "mbr_wrong_link")).status, 404);
  const got = (await (await call("receive", "mbr_ravi", { client: "codex" }, T0 + 150_000)).json()) as { cursor: number };
  await call("receive", "mbr_ravi", { query: `?since=${got.cursor}`, client: "codex" }, T0 + 160_000);

  const s = room.summary(T0 + 3_600_000, null);
  // anonymous: no room id, no member names, no message text
  const text = JSON.stringify(s);
  for (const secret of [id, "Sathya", "Ravi", "hello", "hi back", "mbr_"]) assert.ok(!text.includes(secret), secret);
  assert.match(s.id, /^[0-9a-f-]{36}$/);
  assert.equal(s.created_day, "2026-12-12");
  assert.equal(s.ended, null);
  assert.equal(s.lifetime_hours, 1);
  assert.equal(s.active_minutes, 1, "first message to last");
  assert.deepEqual(s.apps, { claude_code: 1, codex: 1 }, "one member in each app");
  assert.equal(s.members_added, 2);
  assert.equal(s.members_used, 2);
  assert.equal(s.senders, 2);
  assert.equal(s.messages_sent, 2);
  assert.equal(s.messages_read, 1, "Ravi confirmed the host's message");
  assert.equal(s.turns, 2);
  assert.equal(s.reply_avg_seconds, 60);
  assert.equal(s.max_message_bytes, 7);
  assert.equal(s.limits.too_large, 1);
  assert.equal(s.errors["413"], 1);
  assert.equal(s.errors["400"], 1);
  assert.equal(s.errors.wrong_link, 1);
  assert.ok(s.calls.claude_code >= 3 && s.calls.codex >= 4, JSON.stringify(s.calls));
});

test("a room's last summary says how it ended", async () => {
  const { room } = await newRoom();
  const closed = room.summary(T0 + 2 * 3_600_000, "closed");
  assert.equal(closed.ended, "closed");
  assert.equal(closed.ended_day, "2026-12-12");
  assert.equal(room.summary(T0, null).id, closed.id, "one row per room, updated in place");
});

test("the room's Durable Object writes its summary with each stats flush, and how it ended before it's wiped", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../worker/agent-room.ts", import.meta.url), "utf8");
  assert.match(src, /roomSummaryStatement\(db, this\.room\.summary\(now, ended\), now\)/);
  assert.match(src, /this\.wipe\("Room deleted", "expired"\)/);
  assert.match(src, /closed: \(\) => this\.wipe\("Room closed", "closed"\)/);
});
