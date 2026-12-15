import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STYLESHEET, contrast, declarations, themeTokens } from "../../lib/test-theme-tokens.ts";

// Option 3, orange: a second set of token values under [data-theme="orange"], switched on with
// ?theme=orange (and off with ?theme=default). Only values change, so every pair is tested here.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CSS = STYLESHEET();
const BASE = themeTokens(CSS);
const ORANGE = themeTokens(CSS, "orange");
const OVERRIDES = declarations(CSS, '[data-theme="orange"]', "color-");

test("the orange theme gives new values only to tokens that exist", () => {
  assert.ok(OVERRIDES.size >= 20, `${OVERRIDES.size} overrides`);
  for (const name of OVERRIDES.keys()) assert.ok(BASE.has(name), name);
  assert.equal(ORANGE.get("accent-fill"), "#FF8A3D");
  assert.equal(ORANGE.get("canvas"), "#0C0C0A");
});

test("orange: text tokens pass 4.5:1 on the backgrounds they are used on", () => {
  const pairs: [string, string][] = [
    ...["fg-strong", "fg", "fg-soft", "muted", "accent", "accent-hover", "danger", "success", "warn"].flatMap(
      (fg): [string, string][] => [[fg, "canvas"], [fg, "surface"]],
    ),
    ["muted", "raised"],
    ["fg", "raised"],
    ["on-accent", "accent-fill"],
    ["on-accent", "accent-fill-hover"],
    ["on-inverse", "inverse"],
    ["accent-ink", "accent-tint"],
  ];
  for (const [fg, bg] of pairs) {
    const ratio = contrast(ORANGE.get(fg)!, ORANGE.get(bg)!);
    assert.ok(ratio >= 4.5, `${fg} on ${bg}: ${ratio.toFixed(2)}`);
  }
});

test("orange: the editor colours pass 4.5:1, dark and light", () => {
  const ed = (sel: string) => declarations(CSS, sel, "ed-");
  const dark = new Map([...ed(".editor-area"), ...ed('[data-theme="orange"] .editor-area'), ["bg", ORANGE.get("canvas")!]]);
  const light = new Map([...ed(".editor-area.editor-light"), ...ed('[data-theme="orange"] .editor-area.editor-light')]);
  assert.ok(ed('[data-theme="orange"] .editor-area').size > 0 && ed('[data-theme="orange"] .editor-area.editor-light').size > 0);
  for (const [name, t] of [["dark", dark], ["light", light]] as const) {
    for (const [fg, bg] of [["text", "bg"], ["quote", "bg"], ["link", "bg"], ["code-text", "code-bg"], ["pre-text", "pre-bg"], ["td-text", "bg"]]) {
      const ratio = contrast(t.get(fg)!, t.get(bg)!);
      assert.ok(ratio >= 4.5, `${name}: ${fg} ${t.get(fg)} on ${bg} ${t.get(bg)}: ${ratio.toFixed(2)}`);
    }
  }
});

test("the focus ring and the docs links follow the theme's accent", () => {
  assert.match(CSS, /outline: 2px solid var\(--color-accent-line\) !important;/);
  assert.match(CSS, /\.docs-md a \{ color: var\(--color-accent\);/);
});

test("orange headings are monospace, except inside documents (most are in other scripts)", () => {
  assert.match(CSS, /\[data-theme="orange"\] :is\(h1, h2, h3\):not\(\.tiptap \*, \.prose-viewer \*\) \{[^}]*font-family: var\(--font-mono\), var\(--font-sans\);/);
});

test("?theme=orange switches the theme on before the page paints, and ?theme=default off", () => {
  const layout = readFileSync(resolve(ROOT, "src/layouts/Layout.astro"), "utf8");
  const script = layout.slice(layout.indexOf("<script is:inline>"), layout.indexOf("</script>", layout.indexOf("<script is:inline>")));
  assert.ok(layout.indexOf("<script is:inline>") < layout.indexOf("</head>"), "in <head>");
  assert.match(script, /URLSearchParams\(location\.search\)\.get\("theme"\)/);
  assert.match(script, /localStorage\.setItem\("mdshare-theme"/);
  assert.match(script, /=== "orange"/, "only a known theme name is used");
  assert.match(script, /document\.documentElement\.dataset\.theme = "orange"/);
  assert.match(script, /catch/, "private mode without localStorage still loads the page");
});
