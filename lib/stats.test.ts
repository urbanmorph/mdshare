// The public stats (GET /api/stats): lifetime counts, documents and agent rooms. No content.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./test-sqlite-d1.ts";
import { getStats, incrementStat, roomSummaryStatement } from "./stats.ts";
import type { RoomSummary } from "./room.ts";

test("stats include the agent rooms' usage counts, grouped", async () => {
  const { db } = sqliteD1();
  await incrementStat(db, "rooms_created", 3);
  await incrementStat(db, "rooms_active", 2);
  await incrementStat(db, "room_messages_sent", 10);
  await incrementStat(db, "room_messages_confirmed", 9);
  await incrementStat(db, "room_messages_expired", 1);
  await incrementStat(db, "room_calls_chatgpt", 4);
  await incrementStat(db, "room_calls_antigravity", 2);
  await incrementStat(db, "room_files_sent", 7);
  await incrementStat(db, "room_files_saved", 4);
  await incrementStat(db, "documents_created", 5);
  const s = await getStats(db);
  assert.equal(s.documents_created, 5);
  assert.deepEqual(s.rooms, {
    created: 3,
    active: 2,
    messages: { sent: 10, confirmed: 9, expired: 1 },
    delivery_rate: 0.9,
    hop_limit_trips: 0,
    throttled_calls: 0,
    conversations: 0,
    replies: 0,
    files: { sent: 7, saved: 4 },
    calls_by_app: { claude: 0, claude_code: 0, chatgpt: 4, codex: 0, cursor: 0, vscode: 0, antigravity: 2, gemini: 0, windsurf: 0, copilot: 0, cline: 0, zed: 0, goose: 0, opencode: 0, crush: 0, amp: 0, amazon_q: 0, devin: 0, omp: 0, cli: 0, direct: 0, other: 0 },
  });
});

test("no room messages yet: no delivery rate", async () => {
  const { db } = sqliteD1();
  assert.equal((await getStats(db)).rooms.delivery_rate, null);
});

const room = (id: string, senders: number, turns: number) =>
  ({ id, created_day: "2026-12-16", ended: null, senders, turns }) as unknown as RoomSummary;

test("a conversation is a room where 2 or more people's agents sent messages; replies are its turns", async () => {
  const { db, roundTrips } = sqliteD1();
  const now = Date.now();
  await db.batch([
    roomSummaryStatement(db, room("a", 2, 6), now),
    roomSummaryStatement(db, room("b", 3, 10), now),
    roomSummaryStatement(db, room("c", 1, 0), now), // one side only: a message left, not a conversation
    roomSummaryStatement(db, room("d", 0, 0), now), // nobody spoke
  ]);
  const before = roundTrips();
  const s = await getStats(db);
  assert.equal(roundTrips() - before, 1, "one round trip");
  assert.equal(s.rooms.conversations, 2);
  assert.equal(s.rooms.replies, 16);
});

// The answer as it was on 20 December 2026, before rooms.files. Pages, the ops dashboard and anyone
// else reading /api/stats keep working: a new field is added, nothing is renamed, moved or removed.
test("additive: every field the API returned before is still there, with the same name and type", async () => {
  const { db } = sqliteD1();
  const s = await getStats(db);
  const BEFORE = {
    documents_created: "number", documents_shared: "number", comments_posted: "number", collaborators: "number",
    rooms: "object",
  };
  const ROOMS_BEFORE = {
    created: "number", active: "number", messages: "object", hop_limit_trips: "number",
    throttled_calls: "number", conversations: "number", replies: "number", calls_by_app: "object",
  };
  for (const [k, type] of Object.entries(BEFORE)) assert.equal(typeof (s as Record<string, unknown>)[k], type, k);
  for (const [k, type] of Object.entries(ROOMS_BEFORE)) assert.equal(typeof (s.rooms as Record<string, unknown>)[k], type, `rooms.${k}`);
  assert.equal(s.rooms.delivery_rate, null, "delivery_rate: null until a message ends, then a number");
  assert.deepEqual(Object.keys(s.rooms.messages), ["sent", "confirmed", "expired"]);
  assert.deepEqual(s.rooms.files, { sent: 0, saved: 0 }, "the new field, zero on a new database");
});
