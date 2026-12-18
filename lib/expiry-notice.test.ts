// "Days left" on the document page (spec Part E): what a reader is told about when this document,
// or this link, stops working.
import { test } from "node:test";
import assert from "node:assert/strict";
import { expiryNotice } from "./expiry-notice.ts";

const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW + ms).toISOString();
const text = (doc: number | null, link: number | null = null) =>
  expiryNotice(doc === null ? null : at(doc), link === null ? null : at(link), NOW)?.text;

test("nothing is shown when neither the document nor the link expires", () => {
  assert.equal(expiryNotice(null, null, NOW), null);
});

test("a date that can't be read counts as not set", () => {
  assert.equal(expiryNotice("not a date", null, NOW), null);
  assert.equal(expiryNotice(null, "", NOW), null);
  assert.equal(expiryNotice("not a date", at(3 * DAY), NOW)?.text, "This link stops working in 3 days");
  assert.equal(expiryNotice(at(3 * DAY), "garbage", NOW)?.text, "Expires in 3 days");
});

test("days are rounded to the nearest whole day, so a fresh expiry reads as it was set", () => {
  assert.equal(text(90 * DAY - 5_000), "Expires in 90 days", "a new 90-day document, a moment later");
  assert.equal(text(89 * DAY + 23 * HOUR + 59 * MIN), "Expires in 90 days");
  assert.equal(text(11 * DAY + 23 * HOUR), "Expires in 12 days");
  assert.equal(text(36 * HOUR), "Expires in 2 days", "a half day rounds up");
  assert.equal(text(36 * HOUR - 1), "Expires in 1 day", "one day is singular");
});

test("under 24 hours is today; from exactly 24 hours it is 1 day", () => {
  assert.equal(text(DAY), "Expires in 1 day");
  assert.equal(text(23 * HOUR + 59 * MIN), "Expires today", "not rounded up to a day");
  assert.equal(text(DAY - 1), "Expires today");
  assert.equal(text(0), "Expires today", "at the very moment it is not yet past");
});

test("already past: nothing (the page has its own 'access ended' state)", () => {
  assert.equal(text(-1), undefined);
  assert.equal(text(null, -DAY), undefined);
  assert.equal(text(5 * DAY, -1), undefined, "the link ends first, and has ended");
});

test("soon: the number shown is 7 or less", () => {
  const soon = (ms: number) => expiryNotice(at(ms), null, NOW)?.soon;
  assert.equal(soon(7 * DAY), true);
  assert.equal(text(7 * DAY + 11 * HOUR), "Expires in 7 days");
  assert.equal(soon(7 * DAY + 11 * HOUR), true);
  assert.equal(text(7 * DAY + 13 * HOUR), "Expires in 8 days");
  assert.equal(soon(7 * DAY + 13 * HOUR), false);
  assert.equal(soon(HOUR), true);
});

test("whichever ends first: the link's own expiry says the link stops working", () => {
  assert.deepEqual(expiryNotice(at(12 * DAY), at(3 * DAY), NOW), { text: "This link stops working in 3 days", short: "Link ends in 3 days", soon: true });
  assert.deepEqual(expiryNotice(null, at(20 * DAY), NOW), { text: "This link stops working in 20 days", short: "Link ends in 20 days", soon: false });
  assert.deepEqual(expiryNotice(at(3 * DAY), at(12 * DAY), NOW), { text: "Expires in 3 days", short: "Expires in 3 days", soon: true });
  assert.equal(text(3 * DAY, 3 * DAY), "Expires in 3 days", "a tie: the document ends anyway");
  assert.equal(text(null, HOUR), "This link stops working today");
});

test("phones get shorter words for the link; the document's wording is already short", () => {
  assert.equal(expiryNotice(null, at(HOUR), NOW)?.short, "Link ends today");
  assert.equal(expiryNotice(at(12 * DAY), at(DAY), NOW)?.short, "Link ends in 1 day");
  assert.equal(expiryNotice(at(HOUR), null, NOW)?.short, "Expires today");
});
