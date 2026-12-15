import { test } from "node:test";
import assert from "node:assert/strict";
import { copyText, copyTone, COPY_LABEL, COPY_ANNOUNCE } from "./copy-text.ts";
import { BUTTON_TONE } from "./button-tones.ts";

test("copying succeeds, or asks the person to copy by hand", async () => {
  const written: string[] = [];
  Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (t: string) => void written.push(t) } }, configurable: true });
  assert.equal(await copyText("abc"), "copied");
  assert.deepEqual(written, ["abc"]);
  Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async () => { throw new Error("blocked"); } } }, configurable: true });
  assert.equal(await copyText("abc"), "failed");
  assert.equal(COPY_LABEL.failed, "Select and copy");
});

test("the button is the main orange until it has copied, then green", () => {
  assert.equal(copyTone("idle"), BUTTON_TONE.primary);
  assert.equal(copyTone("failed"), BUTTON_TONE.primary);
  assert.match(copyTone("copied"), /bg-success-fill/);
  assert.equal(COPY_ANNOUNCE.idle, "", "nothing is announced before a click");
});
