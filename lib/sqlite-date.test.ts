import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSqliteDate } from "./sqlite-date.ts";

test("SQLite's 'YYYY-MM-DD HH:MM:SS' is read as UTC, whatever the browser's time zone", () => {
  assert.equal(parseSqliteDate("2026-12-14 20:30:00"), Date.UTC(2026, 11, 14, 20, 30, 0));
});

test("ISO times (with Z or an offset) are read as they are", () => {
  assert.equal(parseSqliteDate("2026-12-14T20:30:00.000Z"), Date.UTC(2026, 11, 14, 20, 30, 0));
  assert.equal(parseSqliteDate("2026-12-15T02:00:00+05:30"), Date.UTC(2026, 11, 14, 20, 30, 0));
});
