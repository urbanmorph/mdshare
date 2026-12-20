import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The editor toolbar: buttons in named groups, visible names on the icon buttons, and one
// row that scrolls sideways on a phone. These tests read the source, like a11y.test.ts.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const TOOLBAR = read("components/editor/toolbar.tsx");

test("the buttons are in named groups", () => {
  const groups = [...TOOLBAR.matchAll(/<Group label="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(groups, ["Text", "Headings", "Blocks", "Insert", "Table", "History"]);
  assert.match(TOOLBAR, /role="group"/);
  assert.match(TOOLBAR, /aria-label=\{label\}/);
});

test("Link, Image and Table show their names, not only an icon", () => {
  for (const name of ["Link", "Image", "Table"]) {
    assert.match(TOOLBAR, new RegExp(`<Label>${name}</Label>`), name);
  }
});

test("on every screen the toolbar is one row that scrolls sideways", () => {
  const cls = TOOLBAR.match(/role="toolbar"[\s\S]*?className=\{`([^`]+)`\}/)![1];
  assert.match(cls, /(?<!:)\bflex-nowrap\b/);
  assert.match(cls, /(?<!:)\boverflow-x-auto\b/);
  assert.doesNotMatch(cls, /\bflex-wrap\b/);
});

test("the theme switch is in the More menu and the shortcut, not the toolbar", () => {
  assert.doesNotMatch(TOOLBAR, /Light editor/);
  assert.doesNotMatch(TOOLBAR, /onToggleLight/);
  assert.doesNotMatch(read("components/editor/tiptap-editor.tsx"), /onToggleLight/);
  assert.match(read("src/components/DocumentView.tsx"), /key === "j"/);
});

test("the Comment bubble flips below the selection when the toolbar leaves no room above", () => {
  const src = readFileSync(resolve(ROOT, "components/editor/tiptap-editor.tsx"), "utf8");
  // the boundary is the editor's scroll area, not the page: the toolbar sits above that area
  assert.match(src, /<div ref=\{setScroller\} className="flex-1 min-h-0 overflow-y-auto/);
  assert.match(src, /flip: \{ boundary: scroller, padding: 8 \}/);
  assert.match(src, /\{onRequestComment && scroller && \(/);
});
