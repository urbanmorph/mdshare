import { test } from "node:test";
import assert from "node:assert/strict";
import { countWords } from "./words.ts";

test("counts words, not markdown symbols", () => {
  assert.equal(countWords("# Title\n\n- one\n- two"), 3);
  assert.equal(countWords("| a | b |\n|---|---:|\n| 1 | 2 |"), 4);
  assert.equal(countWords("**bold** and `code` --- don't"), 4);
});

test("counts words in any script", () => {
  assert.equal(countWords("नमस्ते दुनिया"), 2);
  assert.equal(countWords("مرحبا بالعالم"), 2);
});

test("an empty document has no words", () => {
  assert.equal(countWords(""), 0);
  assert.equal(countWords("---\n\n***"), 0);
});
