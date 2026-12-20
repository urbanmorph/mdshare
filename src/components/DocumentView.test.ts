import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const EXTS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/**
 * Every package reached through static imports from `entry`: what the browser must download
 * before the island renders. Type-only imports and lazy import() calls are not followed.
 */
function staticPackages(entry: string): Set<string> {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm)) {
      const spec = m[1];
      const local = spec.startsWith(".") ? resolve(dirname(file), spec) : spec.startsWith("@/") ? resolve(ROOT, spec.slice(2)) : null;
      if (!local) { packages.add(spec); continue; }
      const hit = EXTS.map((e) => local + e).find((p) => existsSync(p) && !p.endsWith("/"));
      if (hit) visit(hit);
    }
  };
  visit(resolve(ROOT, entry));
  return packages;
}

test("a document opens without downloading the editor", () => {
  const tiptap = [...staticPackages("src/components/DocumentView.tsx")].filter((p) => p.startsWith("@tiptap/") || p === "tiptap-markdown");
  assert.deepEqual(tiptap, [], "view-only readers would download Tiptap before seeing any text");
});

test("the walker does find Tiptap when it is imported", () => {
  assert.ok(staticPackages("components/editor/tiptap-editor.tsx").has("@tiptap/react"));
});

const PARSER = (p: string) => p === "unified" || p.startsWith("remark-") || p.startsWith("rehype-") || p === "highlight.js" || p === "lowlight";

test("a document opens without downloading the markdown parser (the server renders the HTML)", () => {
  const parser = [...staticPackages("src/components/DocumentView.tsx")].filter(PARSER);
  assert.deepEqual(parser, [], "the parser loads only when the document changes while it is open");
});

test("the walker does find the parser when it is imported", () => {
  assert.ok([...staticPackages("components/editor/markdown-html.ts")].some(PARSER));
});

test("the page renders the document HTML on the server and shows it before the script runs", () => {
  const page = readFileSync(resolve(ROOT, "src/pages/d/[id].astro"), "utf8");
  assert.match(page, /import \{ markdownToHtml \} from "[./]+components\/editor\/markdown-html"/);
  // Rendered on the server up to a size limit, so a huge document can't use up the Worker's time.
  // 64 KB: a 256 KB document took about 550 ms of Worker time, and the HTML goes out twice
  // (the fallback and the island's prop).
  assert.match(page, /const SERVER_RENDER_MAX = 64 \* 1024;/);
  // never for a document under review: its text isn't sent
  assert.match(page, /const initialHtml = !hidden && doc!\.content\.length <= SERVER_RENDER_MAX \? markdownToHtml\(doc!\.content\) : null/);
  assert.match(page, /initialHtml=\{initialHtml\}/, "the island gets it, so it doesn't render it again");
  assert.match(page, /<div slot="fallback"[\s\S]*?class="[^"]*\bdoc-prose\b[^"]*"[^>]*set:html=\{initialHtml\}/);
});

test("the viewer uses the server's HTML and loads the parser only for a changed document", () => {
  const viewer = readFileSync(resolve(ROOT, "components/editor/markdown-viewer.tsx"), "utf8");
  assert.doesNotMatch(viewer, /^import\s[^;]*from\s+["']\.\/markdown-html["']/m);
  assert.match(viewer, /import\("\.\/markdown-html"\)/);
  assert.match(viewer, /initialHtml/);
});

test("fonts don't swap after the first paint (the swap delayed the largest content to 3.1 s on a slow phone)", () => {
  const css = readFileSync(resolve(ROOT, "src/styles/globals.css"), "utf8");
  const faces = [...css.matchAll(/@font-face \{[^}]*\}/g)].map((m) => m[0]);
  assert.equal(faces.length, 4, "Geist and Geist Mono, each a Latin subset and the full file");
  for (const f of faces) assert.match(f, /font-display: optional;/);
  const layout = readFileSync(resolve(ROOT, "src/layouts/Layout.astro"), "utf8");
  assert.match(layout, /<link rel="preload" href="\/fonts\/Geist-Latin\.woff2" as="font"/);
});

test("the editor renders on its first pass, so the column never collapses", () => {
  // immediatelyRender: false rendered nothing for one frame, and the status bar jumped up under the
  // header and back (layout shift 0.16 on a slow phone). The island only runs in the browser.
  const editor = readFileSync(resolve(ROOT, "components/editor/tiptap-editor.tsx"), "utf8");
  assert.match(editor, /immediatelyRender: true/);
});

test("the reader view is written once: it is the editor's loading view and the view-only page", () => {
  const view = readFileSync(resolve(ROOT, "src/components/DocumentView.tsx"), "utf8");
  assert.equal(view.match(/<MarkdownViewer\b/g)?.length, 1);
  assert.match(view, /<Suspense fallback=\{editable \? <>\{toolbarSpace\}\{reader\}<\/> : reader\}>/);
});

test("an edit or admin link keeps the toolbar's space from the first paint, so the text never jumps down", () => {
  const frame = readFileSync(resolve(ROOT, "components/editor/toolbar-frame.ts"), "utf8");
  assert.match(frame, /export const TOOLBAR_FRAME = "/);
  assert.match(frame, /export const TOOLBAR_ROW = "h-11 sm:h-8"/, "the buttons' height: 44 px on a phone, 32 px from 640 px");
  // the toolbar and both placeholders take their height from the same two classes
  const toolbar = readFileSync(resolve(ROOT, "components/editor/toolbar.tsx"), "utf8");
  assert.match(toolbar, /role="toolbar"[\s\S]*?className=\{`[^`]*\$\{TOOLBAR_FRAME\}`\}/);
  assert.match(toolbar, /className=\{`\$\{TOOLBAR_ROW\} /, "every button is the row's height");
  assert.doesNotMatch(toolbar, /\bh-11 sm:h-8\b/, "the height is written once, in toolbar-frame.ts");
  const view = readFileSync(resolve(ROOT, "src/components/DocumentView.tsx"), "utf8");
  assert.match(view, /<Suspense fallback=\{editable \? <>\{toolbarSpace\}\{reader\}<\/> : reader\}>/, "comment links have no toolbar, so no space");
  assert.match(view, /const toolbarSpace = <div aria-hidden="true" className=\{TOOLBAR_FRAME\}><div className=\{TOOLBAR_ROW\} \/><\/div>;/);
  const page = readFileSync(resolve(ROOT, "src/pages/d/[id].astro"), "utf8");
  assert.match(page, /const editable = permission === "admin" \|\| permission === "edit";/);
  const fallback = page.slice(page.indexOf('<div slot="fallback"'), page.indexOf("</DocumentView>"));
  // header (65 px), then the toolbar's space for an editable link, then the reading area's padding, as the island lays them out
  assert.match(fallback, /<div aria-hidden="true" class="h-\[65px\] shrink-0" \/>\s*\{editable && <div aria-hidden="true" class=\{TOOLBAR_FRAME\}><div class=\{TOOLBAR_ROW\} \/><\/div>\}\s*<div class="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">/);
});
