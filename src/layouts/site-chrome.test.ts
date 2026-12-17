import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The content pages share one header, one footer and one page layout (ContentPage.astro).
// These tests read the source, like a11y.test.ts.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");

const CONTENT_PAGES = [
  "src/pages/about.astro",
  "src/pages/agent-rooms.astro",
  "src/pages/new.astro",
  "src/pages/compare.astro",
  "src/pages/convert-and-share-markdown.astro",
  "src/pages/install-mdshare-plugin.astro",
  "src/pages/privacy.astro",
  "src/pages/terms.astro",
  "src/pages/share-markdown-with-ai.astro",
  "src/pages/docs/index.astro",
  "src/pages/404.astro",
];
const HEADER = "src/components/SiteHeader.astro";
const FOOTER = "src/components/SiteFooter.astro";
const LAYOUT = "src/layouts/ContentPage.astro";

/** The internal pages a link list points to, e.g. "/docs". */
const internalLinks = (src: string) => [...src.matchAll(/href(?:=|: )"(\/[^"#?]*)"/g)].map((m) => m[1]);
const pageExists = (path: string) =>
  path === "/" || [`src/pages${path}.astro`, `src/pages${path}/index.astro`].some((f) => existsSync(resolve(ROOT, f)));

test("each content page uses the shared layout and has no header or footer links of its own", () => {
  for (const file of CONTENT_PAGES) {
    const src = read(file);
    assert.match(src, /import ContentPage from "[./]*layouts\/ContentPage\.astro"/, file);
    assert.doesNotMatch(src, /<header[\s>]/, `${file}: the header comes from SiteHeader`);
    assert.doesNotMatch(src, /aria-label="mdshare pages"/, `${file}: the page links come from SiteFooter`);
  }
});

test("the layout renders the header, a main area and the footer, in that order", () => {
  const src = read(LAYOUT);
  const order = ["<SiteHeader", "<main", "<slot", "</main>", "<SiteFooter"].map((s) => src.indexOf(s));
  assert.ok(order.every((i) => i >= 0), "all parts present");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "in order");
  assert.match(src, /<SiteHeader[^>]*current=\{current\}/);
});

test("the header links the main pages and marks the current one", () => {
  const src = read(HEADER);
  assert.match(src, /<header[\s>]/);
  assert.match(src, /<nav aria-label="Main"/);
  for (const href of ["/docs", "/agent-rooms", "/install-mdshare-plugin", "/about"]) assert.ok(internalLinks(src).includes(href), href);
  assert.match(src, /aria-current=\{[^}]*"page"/, "the current page has aria-current");
  assert.match(src, />\s*New document\s*</, "a New document link");
});

test("on a phone the header links go into a menu that opens without a script", () => {
  const src = read(HEADER);
  assert.match(src, /<details[\s>]/);
  assert.match(src, /<summary[^>]*>[\s\S]*?Menu[\s\S]*?<\/summary>/);
  // the one script only closes the menu (Escape, a tap outside, a chosen link)
  const scripts = [...src.matchAll(/<script is:inline>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1);
  assert.doesNotMatch(scripts[0], /setAttribute\("open"|\.open = true/, "the script never opens the menu");
});

test("the footer links privacy, GitHub and the pages that are not in the header", () => {
  const src = read(FOOTER);
  assert.match(src, /<footer[\s>]/);
  for (const href of ["/privacy", "/share-markdown-with-ai", "/convert-and-share-markdown"]) assert.ok(internalLinks(src).includes(href), href);
  assert.match(src, /href(?:=|: )"https:\/\/github\.com\/urbanmorph\/mdshare"/);
});

test("every header and footer link opens a page that exists", () => {
  for (const file of [HEADER, FOOTER]) {
    for (const href of internalLinks(read(file))) assert.ok(pageExists(href), `${file}: ${href}`);
  }
});

test("header and footer links are at least 24 px high", () => {
  for (const file of [HEADER, FOOTER]) {
    const src = read(file);
    const tags = [...src.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
    assert.ok(tags.length > 0, file);
    for (const tag of tags) {
      // A link sets min-h-* itself, or uses the file's LINK class (checked below).
      // tap gives 24 px for a mouse and 44 px for a finger
      assert.match(tag, /\bmin-h-(6|7|8|9|10|11|12)\b|\btap\b|\{LINK\}/, `${file}: ${tag}`);
    }
    const shared = src.match(/const LINK = "([^"]*)"/)?.[1];
    if (/\{LINK\}/.test(src)) assert.match(shared ?? "", /\bmin-h-(6|7|8|9|10|11|12)\b|\btap\b/, `${file}: LINK`);
  }
});

test("each page names a current page the header knows", () => {
  const known = [...read(HEADER).matchAll(/key: "([a-z-]+)"/g)].map((m) => m[1]);
  for (const file of CONTENT_PAGES) {
    const current = read(file).match(/<ContentPage[^>]*\scurrent="([a-z-]+)"/)?.[1];
    if (current) assert.ok(known.includes(current), `${file}: ${current}`);
  }
});
