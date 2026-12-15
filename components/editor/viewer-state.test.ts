import { test } from "node:test";
import assert from "node:assert/strict";
import { firstRender, needsParser } from "./viewer-state.ts";

// MarkdownViewer: the server's HTML shows first, with no parser; the parser loads only when the
// text changes while the page is open, or when the server didn't render it.

test("the server's HTML is the first view, and needs no parser", () => {
  const r = firstRender("<p>Hi</p>", "Hi");
  assert.deepEqual(r, { content: "Hi", html: "<p>Hi</p>" });
  assert.equal(needsParser(r, "Hi"), false);
});

test("a change while open loads the parser", () => {
  assert.equal(needsParser(firstRender("<p>Hi</p>", "Hi"), "Hi there"), true);
});

test("with no server HTML (too large), the parser renders it", () => {
  const r = firstRender(undefined, "Hi");
  assert.equal(r, null);
  assert.equal(needsParser(r, "Hi"), true);
});

test("MarkdownViewer uses these, not its own copy", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./markdown-viewer.tsx", import.meta.url), "utf8");
  assert.match(src, /useState<Rendered>\(\(\) => firstRender\(initialHtml, initialContent\)\)/);
  assert.match(src, /if \(!needsParser\(rendered, content\)\) return;/);
});
