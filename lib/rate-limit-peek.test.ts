// The daily cap on new recordings counts recordings that started, not attempts: the public route can't see
// who is calling, and claude.ai and ChatGPT users share addresses, so counting every attempt would let one
// caller use up the day's allowance for everyone behind that address, with calls to rooms that don't exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkDurableRateLimit, peekDurableRateLimit } from "./rate-limit.ts";
import { sqliteD1 } from "./test-sqlite-d1.ts";

const DAY = { max: 3, windowSec: 86400 };

test("looking at a durable limit counts nothing; it refuses only once the count reached the limit", async () => {
  const { db, d } = sqliteD1();
  const rows = () => (d.prepare("SELECT count FROM rate_limits").all() as { count: number }[]).map((r) => r.count);
  for (let i = 0; i < 10; i++) assert.equal((await peekDurableRateLimit(db, "1.2.3.4", "cap", DAY, "salt")).allowed, true);
  assert.deepEqual(rows(), [], "ten looks, nothing counted");
  for (let i = 0; i < 2; i++) await checkDurableRateLimit(db, "1.2.3.4", "cap", DAY, "salt");
  assert.deepEqual([(await peekDurableRateLimit(db, "1.2.3.4", "cap", DAY, "salt")).allowed, rows()], [true, [2]]);
  await checkDurableRateLimit(db, "1.2.3.4", "cap", DAY, "salt");
  const full = await peekDurableRateLimit(db, "1.2.3.4", "cap", DAY, "salt");
  assert.deepEqual([full.allowed, full.remaining], [false, 0]);
  assert.ok(full.resetAt > Date.now());
  assert.equal((await peekDurableRateLimit(db, "5.6.7.8", "cap", DAY, "salt")).allowed, true, "another address has its own count");
  // a window that ended counts as empty
  d.prepare("UPDATE rate_limits SET reset_at = ?").run(Date.now() - 1000);
  assert.equal((await peekDurableRateLimit(db, "1.2.3.4", "cap", DAY, "salt")).allowed, true);
});

test("the public route looks before a start_recording goes to the room, and counts only a start the room answered 201", () => {
  const route = readFileSync(new URL("../src/pages/api/rooms/[id]/[action].ts", import.meta.url), "utf8");
  const look = route.indexOf('peekDurableRateLimit(getDB(), clientIp(request), "room-recording-daily"');
  const forward = route.indexOf("roomStub(id).fetch(");
  const count = route.indexOf('checkDurableRateLimit(getDB(), clientIp(request), "room-recording-daily"');
  assert.ok(look > 0 && look < forward && forward < count, "look, forward, then count");
  assert.match(route.slice(forward, count), /starting && res\.status === 201/);
});
