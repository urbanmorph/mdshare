import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { DELETE_EXPIRED_DOCUMENTS, runCleanup, MAX_VERSIONS } from "./cleanup.ts";
import { sqliteD1, addDoc } from "./test-sqlite-d1.ts";

// The daily cron's delete, run on real SQLite (D1 is SQLite). expires_at is stored as
// JavaScript's ISO string ("2026-10-25T01:31:10.123Z"), but datetime('now') returns
// "2026-10-25 07:38:50". Compared as text, "T" sorts after " ", so a document that
// expired earlier the same UTC day survived the run until the next day's.

function db(nowIso: string, docs: Record<string, string | null>) {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE documents (id TEXT PRIMARY KEY, expires_at TEXT)");
  const ins = d.prepare("INSERT INTO documents (id, expires_at) VALUES (?, ?)");
  for (const [id, exp] of Object.entries(docs)) ins.run(id, exp);
  // pin "now" so the test doesn't depend on the clock
  const sql = DELETE_EXPIRED_DOCUMENTS.replaceAll("'now'", `'${nowIso}'`);
  d.exec(sql);
  return (d.prepare("SELECT id FROM documents ORDER BY id").all() as { id: string }[]).map((r) => r.id);
}

test("deletes a document that expired earlier the same UTC day", () => {
  assert.deepEqual(db("2026-10-25 03:00:00", { sameday: "2026-10-25T01:31:10.123Z" }), []);
});

test("deletes documents that expired on earlier days", () => {
  assert.deepEqual(db("2026-10-25 03:00:00", { old: "2026-10-20T12:00:00.000Z" }), []);
});

test("keeps documents that haven't expired, later the same day or after, and ones with no expiry", () => {
  assert.deepEqual(
    db("2026-10-25 03:00:00", {
      later_today: "2026-10-25T05:30:51.277Z",
      next_year: "2027-01-21T15:14:43.945Z",
      never: null,
    }),
    ["later_today", "never", "next_year"]
  );
});

// ----- the daily run and what it logs (ops reads these lines: worker/src/collect/jobs.js) -----

/** A fake D1: answers each statement with a number of changes, or throws for the one named. */
function fakeD1(changes: number[], failOn?: RegExp) {
  const ran: string[] = [];
  let i = 0;
  const stmt = (sql: string) => ({
    bind: () => stmt(sql),
    run: async () => {
      ran.push(sql);
      if (failOn?.test(sql)) throw new Error("D1_ERROR: database is locked");
      return { meta: { changes: changes[i++] ?? 0 } };
    },
  });
  return { db: { prepare: stmt }, ran };
}

function captureLogs<T>(fn: () => Promise<T>) {
  const lines: { level: string; msg: string }[] = [];
  const orig = { warn: console.warn, error: console.error };
  console.warn = (...a: unknown[]) => { lines.push({ level: "warn", msg: a.join(" ") }); };
  console.error = (...a: unknown[]) => { lines.push({ level: "error", msg: a.join(" ") }); };
  return fn().finally(() => Object.assign(console, orig)).then((r) => ({ r, lines }), (e) => ({ e, lines }));
}

test("runCleanup: one [cleanup] line saying what each delete removed", async () => {
  const { db, ran } = fakeD1([41, 14, 2, 7, 3, 0]);
  const { lines } = await captureLogs(() => runCleanup(db, Date.parse("2026-11-13T03:00:00Z")));
  assert.equal(ran.length, 6, "four deletes, old room summaries, the day's totals");
  assert.deepEqual(lines, [
    { level: "warn", msg: "[cleanup] deleted 41 expired documents, 14 stale rate-limit rows, 2 unused keyrings, 7 old versions, 3 old room summaries" },
  ]);
});

test("runCleanup: a failure is logged as an error line ops can read, and still fails the run", async () => {
  const { db } = fakeD1([5], /rate_limits/);
  const out = (await captureLogs(() => runCleanup(db, Date.now()))) as { e?: Error; lines: { level: string; msg: string }[] };
  assert.ok(out.e, "the run still throws, so Cloudflare counts the exception");
  assert.deepEqual(out.lines, [{ level: "error", msg: "[cleanup] failed: D1_ERROR: database is locked" }]);
});

// ----- version history is pruned to the newest MAX_VERSIONS per document (the API lists 50) -----

test("runCleanup keeps each document's newest versions and deletes the rest", async () => {
  const { d, db } = sqliteD1();
  addDoc(d, "big");
  addDoc(d, "small");
  const ins = d.prepare("INSERT INTO versions (id, document_id, content, content_hash, created_at) VALUES (?, ?, 'c', 'h', ?)");
  const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString().replace("T", " ").slice(0, 19);
  for (let i = 0; i < MAX_VERSIONS + 5; i++) ins.run(`big-${i}`, "big", at(i));
  ins.run("big-tie", "big", at(MAX_VERSIONS + 4)); // same second as the newest: both kept, by insertion order
  for (let i = 0; i < 3; i++) ins.run(`small-${i}`, "small", at(i));

  await captureLogs(() => runCleanup(db as never, Date.now()));

  const ids = (doc: string) =>
    (d.prepare("SELECT id FROM versions WHERE document_id = ? ORDER BY created_at, rowid").all(doc) as { id: string }[]).map((r) => r.id);
  const big = ids("big");
  assert.equal(big.length, MAX_VERSIONS);
  assert.equal(big[0], "big-6", "the oldest six (of 56) are gone");
  assert.equal(big.at(-1), "big-tie");
  assert.deepEqual(ids("small"), ["small-0", "small-1", "small-2"]);
});

test("runCleanup snapshots the totals for the day and drops room summaries older than a year", async () => {
  const { db } = sqliteD1();
  const now = Date.parse("2026-12-16T03:00:00Z");
  const ins = "INSERT INTO room_summaries (id, created_day, updated_at, summary) VALUES (?, ?, ?, '{}')";
  await db.prepare(ins).bind("old", "2025-11-01", "2025-12-01T00:00:00.000Z").run();
  await db.prepare(ins).bind("recent", "2026-12-15", "2026-12-15T10:00:00.000Z").run();
  await db.prepare("UPDATE stats SET value = 34 WHERE key = 'rooms_created'").run();
  await runCleanup(db as never, now);
  const left = (await db.prepare("SELECT id FROM room_summaries ORDER BY id").all()).results as { id: string }[];
  assert.deepEqual(left.map((r) => r.id), ["recent"]);
  const snap = (await db.prepare("SELECT value FROM stats_daily WHERE day = '2026-12-16' AND key = 'rooms_created'").first()) as { value: number };
  assert.equal(snap.value, 34);
  // a second run on the same day replaces the snapshot rather than adding one
  await runCleanup(db as never, now);
  const n = (await db.prepare("SELECT count(*) AS n FROM stats_daily WHERE key = 'rooms_created'").first()) as { n: number };
  assert.equal(n.n, 1);
});

test("a room's summary is one row, updated in place, with no room id in it", async () => {
  const { roomSummaryStatement } = await import("./stats.ts");
  const { db } = sqliteD1();
  const s = { id: "8f0c2a4e-0000-4000-8000-000000000001", created_day: "2026-12-15", ended: null, ended_day: null, lifetime_hours: 1, active_minutes: 2, members_added: 2, members_used: 2, senders: 2, messages_sent: 4, messages_read: 3, messages_expired: 0, turns: 4, reply_avg_seconds: 30, max_message_bytes: 120, apps: { claude_code: 1, codex: 1 }, calls: {}, limits: { members_cap: 0, waiting_cap: 0, too_large: 0, inactive_recipients: 0, hop_limit: 0, throttled: {} }, errors: {}, files: { sent: {}, saved: 0, refused: {} } };
  await roomSummaryStatement(db as never, s, Date.parse("2026-12-15T10:00:00Z")).run();
  await roomSummaryStatement(db as never, { ...s, ended: "closed", ended_day: "2026-12-15", messages_sent: 5 }, Date.parse("2026-12-15T11:00:00Z")).run();
  const rows = (await db.prepare("SELECT * FROM room_summaries").all()).results as { id: string; ended: string; updated_at: string; summary: string }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ended, "closed");
  assert.equal(rows[0].updated_at, "2026-12-15T11:00:00.000Z");
  assert.equal(JSON.parse(rows[0].summary).messages_sent, 5);
  assert.deepEqual(JSON.parse(rows[0].summary).apps, { claude_code: 1, codex: 1 });
});
