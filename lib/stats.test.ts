// The public stats (GET /api/stats): lifetime counts, documents and agent rooms. No content.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./test-sqlite-d1.ts";
import { getStats, incrementStat } from "./stats.ts";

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
    calls_by_app: { claude: 0, claude_code: 0, chatgpt: 4, codex: 0, cursor: 0, vscode: 0, antigravity: 2, gemini: 0, other: 0 },
  });
});

test("no room messages yet: no delivery rate", async () => {
  const { db } = sqliteD1();
  assert.equal((await getStats(db)).rooms.delivery_rate, null);
});
