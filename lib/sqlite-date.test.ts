import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSqliteDate, timeAgo } from "./sqlite-date.ts";

test("SQLite's 'YYYY-MM-DD HH:MM:SS' is read as UTC, whatever the browser's time zone", () => {
  assert.equal(parseSqliteDate("2026-12-14 20:30:00"), Date.UTC(2026, 11, 14, 20, 30, 0));
});

test("ISO times (with Z or an offset) are read as they are", () => {
  assert.equal(parseSqliteDate("2026-12-14T20:30:00.000Z"), Date.UTC(2026, 11, 14, 20, 30, 0));
  assert.equal(parseSqliteDate("2026-12-15T02:00:00+05:30"), Date.UTC(2026, 11, 14, 20, 30, 0));
});

test("timeAgo gives the age of a D1 timestamp at a given time", () => {
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  assert.equal(timeAgo("2026-12-15 11:59:30", now), "just now");
  assert.equal(timeAgo("2026-12-15 11:55:00", now), "5m ago");
  assert.equal(timeAgo("2026-12-15 09:00:00", now), "3h ago");
  assert.equal(timeAgo("2026-12-13 12:00:00", now), "2d ago");
});

test("timeAgo says just now for a time a little ahead of the clock", () => {
  assert.equal(timeAgo("2026-12-15 12:00:05", Date.UTC(2026, 11, 15, 12, 0, 0)), "just now");
});
