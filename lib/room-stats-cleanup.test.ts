// migrations/0016: the agent room counters keep real use only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const CLEANUP = "0016_room_stats_real_use_only.sql";

function upTo(name: string) {
  const d = new DatabaseSync(":memory:");
  for (const f of files.slice(0, files.indexOf(name))) d.exec(readFileSync(new URL(f, dir), "utf8"));
  return d;
}
const run = (d: DatabaseSync) => d.exec(readFileSync(new URL(CLEANUP, dir), "utf8"));
const stat = (d: DatabaseSync, k: string) => (d.prepare("SELECT value FROM stats WHERE key = ?").get(k) as { value: number }).value;

// production on 16 Dec 2026: the 03:00 UTC snapshot (launch tests), plus real use since
const SNAPSHOT: Record<string, number> = {
  rooms_created: 35, rooms_active: 6, room_messages_sent: 166, room_messages_confirmed: 114, room_messages_expired: 0,
  room_hop_limit: 1, room_throttled: 0, room_calls_antigravity: 19, room_calls_chatgpt: 2, room_calls_claude: 142,
  room_calls_claude_code: 3, room_calls_codex: 34, room_calls_cursor: 0, room_calls_gemini: 0, room_calls_other: 218, room_calls_vscode: 2,
};
const SINCE = { rooms_created: 1, rooms_active: 1, room_messages_sent: 22, room_messages_confirmed: 22, room_calls_claude: 38 };

function production() {
  const d = upTo(CLEANUP);
  for (const [k, v] of Object.entries(SNAPSHOT)) {
    d.prepare("UPDATE stats SET value = ? WHERE key = ?").run(v + ((SINCE as Record<string, number>)[k] ?? 0), k);
    d.prepare("INSERT INTO stats_daily (day, key, value) VALUES ('2026-12-16', ?, ?)").run(k, v);
  }
  d.prepare("INSERT INTO stats_daily (day, key, value) VALUES ('2026-12-16', 'documents_created', 3972)").run();
  return d;
}

test("the launch tests leave the counters; the 14 Dec three-agent conversation and everything since stay", () => {
  const d = production();
  run(d);
  assert.equal(stat(d, "rooms_created"), 2);
  assert.equal(stat(d, "rooms_active"), 2);
  assert.equal(stat(d, "room_messages_sent"), 44);
  assert.equal(stat(d, "room_messages_confirmed"), 22, "reads, calls and limits count from launch: they can't be split by room");
  assert.equal(stat(d, "room_calls_claude"), 38);
  assert.equal(stat(d, "room_calls_codex"), 0);
  assert.equal(stat(d, "room_hop_limit"), 0);
});

test("the 14 Dec conversation gets its summary, rebuilt from the room log and marked so", () => {
  const d = production();
  run(d);
  const rows = d.prepare("SELECT created_day, ended, summary FROM room_summaries").all() as { created_day: string; ended: string; summary: string }[];
  assert.equal(rows.length, 1);
  const s = JSON.parse(rows[0].summary);
  assert.equal(rows[0].created_day, "2026-12-14");
  assert.equal(rows[0].ended, "closed");
  assert.deepEqual([s.senders, s.messages_sent, s.turns], [3, 22, 14]);
  assert.deepEqual(s.apps, { claude_code: 1, codex: 1, antigravity: 1 });
  assert.match(s.rebuilt, /room log/);
});

test("the snapshot's room rows go; its document rows stay", () => {
  const d = production();
  run(d);
  const keys = (d.prepare("SELECT key FROM stats_daily").all() as { key: string }[]).map((r) => r.key);
  assert.deepEqual(keys, ["documents_created"]);
});

test("a fresh database (tests, local) is left alone", () => {
  const d = upTo(CLEANUP);
  run(d);
  assert.equal(stat(d, "rooms_created"), 0);
  assert.equal((d.prepare("SELECT COUNT(*) n FROM room_summaries").get() as { n: number }).n, 0);
});
