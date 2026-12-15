import { test } from "node:test";
import assert from "node:assert/strict";
import { menuIndex, rovingIndex, trapIndex } from "./focus-keys.ts";

test("arrow keys move along a toolbar and wrap at the ends", () => {
  assert.equal(rovingIndex(5, 0, "ArrowRight"), 1);
  assert.equal(rovingIndex(5, 4, "ArrowRight"), 0);
  assert.equal(rovingIndex(5, 0, "ArrowLeft"), 4);
  assert.equal(rovingIndex(5, 2, "Home"), 0);
  assert.equal(rovingIndex(5, 2, "End"), 4);
});

test("other keys and empty toolbars leave focus alone", () => {
  assert.equal(rovingIndex(5, 2, "Enter"), null);
  assert.equal(rovingIndex(5, 2, "ArrowDown"), null);
  assert.equal(rovingIndex(0, 0, "ArrowRight"), null);
});

test("focus that is outside the toolbar starts at the first or last button", () => {
  assert.equal(rovingIndex(5, -1, "ArrowRight"), 0);
  assert.equal(rovingIndex(5, -1, "ArrowLeft"), 4);
});

test("Tab stays inside a dialog: from the last to the first, and back with Shift", () => {
  assert.equal(trapIndex(3, 2, false), 0);
  assert.equal(trapIndex(3, 0, true), 2);
  assert.equal(trapIndex(3, 1, false), null, "the browser moves focus in the middle");
  assert.equal(trapIndex(3, -1, false), 0, "focus outside comes back in");
  assert.equal(trapIndex(0, 0, false), null);
});

test("menuIndex: Down and Up move through a menu and wrap; Home and End jump", () => {
  assert.equal(menuIndex(4, -1, "ArrowDown"), 0);
  assert.equal(menuIndex(4, -1, "ArrowUp"), 3);
  assert.equal(menuIndex(4, 0, "ArrowDown"), 1);
  assert.equal(menuIndex(4, 3, "ArrowDown"), 0);
  assert.equal(menuIndex(4, 0, "ArrowUp"), 3);
  assert.equal(menuIndex(4, 2, "Home"), 0);
  assert.equal(menuIndex(4, 1, "End"), 3);
  assert.equal(menuIndex(4, 1, "ArrowRight"), null);
  assert.equal(menuIndex(0, -1, "ArrowDown"), null);
});
