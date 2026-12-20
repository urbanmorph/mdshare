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

// The parser is a chunk loaded on demand. Offline, or just after a deploy, that load can fail: the
// failure must not be kept, or no later change would ever render in that tab.
test("loadOnce: a failed load is forgotten, so the next call loads again and succeeds", async () => {
  const { loadOnce } = await import("./viewer-state.ts");
  let calls = 0;
  const load = loadOnce(async () => { calls++; if (calls === 1) throw new Error("chunk failed"); return "parser"; });
  await assert.rejects(load(), /chunk failed/);
  assert.equal(await load(), "parser");
  assert.equal(await load(), "parser", "then kept");
  assert.equal(calls, 2);
});

test("loadOnce: two callers share one load in flight", async () => {
  const { loadOnce } = await import("./viewer-state.ts");
  let calls = 0;
  let finish!: (v: string) => void;
  const load = loadOnce(() => { calls++; return new Promise<string>((r) => (finish = r)); });
  const a = load(), b = load();
  finish("parser");
  assert.deepEqual(await Promise.all([a, b]), ["parser", "parser"]);
  assert.equal(calls, 1);
});

test("loadOnce: a failure caught by its caller leaves no unhandled rejection", async () => {
  const { loadOnce } = await import("./viewer-state.ts");
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const load = loadOnce(() => Promise.reject(new Error("offline")));
    await load().catch(() => {});
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("MarkdownViewer loads the parser through loadOnce and catches a failure, keeping the old HTML", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./markdown-viewer.tsx", import.meta.url), "utf8");
  assert.match(src, /const loadParser = loadOnce\(\(\) => import\("\.\/markdown-html"\)\.then\(\(m\) => m\.markdownToHtml\)\);/);
  assert.doesNotMatch(src, /\?\?=/, "no promise cached by hand");
  assert.match(src, /loadParser\(\)\s*\.then\(\(render\) => current && setRendered\(\{ content, html: render\(content\) \}\)\)\s*\.catch\(\(\) => \{/);
});
