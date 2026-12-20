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
    calls_by_app: { claude: 0, claude_code: 0, chatgpt: 4, codex: 0, cursor: 0, vscode: 0, antigravity: 2, gemini: 0, windsurf: 0, copilot: 0, cline: 0, zed: 0, goose: 0, opencode: 0, crush: 0, amp: 0, amazon_q: 0, devin: 0, cli: 0, direct: 0, other: 0 },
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
