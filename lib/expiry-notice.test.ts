// "Days left" on the document page (spec Part E): what a reader is told about when this document,
// or this link, stops working.
import { test } from "node:test";
import assert from "node:assert/strict";
import { expiryNotice } from "./expiry-notice.ts";

const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW + ms).toISOString();

test("nothing is shown when neither the document nor the link expires", () => {
  assert.equal(expiryNotice(null, null, NOW), null);
});

test("a date that can't be read counts as not set", () => {
  assert.equal(expiryNotice("not a date", null, NOW), null);
  assert.equal(expiryNotice(null, "", NOW), null);
  assert.deepEqual(expiryNotice("not a date", at(3 * DAY), NOW), { text: "This link stops working in 3 days", soon: true });
  assert.deepEqual(expiryNotice(at(3 * DAY), "garbage", NOW), { text: "Expires in 3 days", soon: true });
});

test("whole days left, rounded down; one day is singular", () => {
  assert.deepEqual(expiryNotice(at(12 * DAY + 23 * HOUR), null, NOW), { text: "Expires in 12 days", soon: false });
  assert.deepEqual(expiryNotice(at(2 * DAY - 1), null, NOW), { text: "Expires in 1 day", soon: true });
});

test("exactly 24 hours left is 1 day; under 24 hours is today", () => {
  assert.equal(expiryNotice(at(DAY), null, NOW)?.text, "Expires in 1 day");
  assert.equal(expiryNotice(at(DAY - 1), null, NOW)?.text, "Expires today");
  assert.equal(expiryNotice(at(0), null, NOW)?.text, "Expires today", "at the very moment it is not yet past");
});

test("already past: nothing (the page has its own 'access ended' state)", () => {
  assert.equal(expiryNotice(at(-1), null, NOW), null);
  assert.equal(expiryNotice(null, at(-DAY), NOW), null);
  assert.equal(expiryNotice(at(5 * DAY), at(-1), NOW), null, "the link ends first, and has ended");
});

test("soon is 7 days or less, as the text reads", () => {
  assert.equal(expiryNotice(at(7 * DAY), null, NOW)?.soon, true);
  assert.equal(expiryNotice(at(8 * DAY - 1), null, NOW)?.soon, true, "still reads 'in 7 days'");
  assert.equal(expiryNotice(at(8 * DAY), null, NOW)?.soon, false);
  assert.equal(expiryNotice(at(HOUR), null, NOW)?.soon, true);
});

test("whichever ends first: the link's own expiry says the link stops working", () => {
  assert.deepEqual(expiryNotice(at(12 * DAY), at(3 * DAY), NOW), { text: "This link stops working in 3 days", soon: true });
  assert.deepEqual(expiryNotice(null, at(20 * DAY), NOW), { text: "This link stops working in 20 days", soon: false });
  assert.deepEqual(expiryNotice(at(3 * DAY), at(12 * DAY), NOW), { text: "Expires in 3 days", soon: true });
  assert.equal(expiryNotice(at(3 * DAY), at(3 * DAY), NOW)?.text, "Expires in 3 days", "a tie: the document ends anyway");
  assert.equal(expiryNotice(null, at(HOUR), NOW)?.text, "This link stops working today");
});
