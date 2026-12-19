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

test("the header links Rooms, Documents and Set up your app, marks the current one, and offers Start a room", () => {
  const src = read(HEADER);
  assert.match(src, /<header[\s>]/);
  assert.match(src, /<nav aria-label="Main"/);
  for (const [href, label] of [["/agent-rooms", "Rooms"], ["/new", "Documents"], ["/install-mdshare-plugin", "Set up your app"]]) {
    assert.ok(internalLinks(src).includes(href), href);
    assert.match(src, new RegExp(`href: "${href}", label: "${label}"`), label);
  }
  assert.match(src, /aria-current=\{[^}]*"page"/, "the current page has aria-current");
  // a room is started by asking your assistant, so the button leads to the setup steps
  assert.match(read("lib/site-links.ts"), /START_ROOM = "\/install-mdshare-plugin#start"/);
  assert.equal(src.match(/href=\{START_ROOM\}[^>]*>\s*Start a room\s*</g)?.length, 2, "wide header and phone menu");
  assert.match(read("src/pages/install-mdshare-plugin.astro"), /id="start"/, "the anchor exists");
});

test("the header is the new system: the wordmark with its orange half, no border, a filled round button", () => {
  const src = read(HEADER);
  assert.match(src, /<a href="\/" class="tap [^"]*text-\[22px\][^"]*">md<span class="text-accent">share<\/span><\/a>/);
  assert.match(read("src/components/SiteFooter.astro"), />md<span class="text-accent">share<\/span><\/a>/, "the footer's wordmark too");
  assert.doesNotMatch(src, /<header class="[^"]*border-b/);
  assert.match(src, /rounded-full/);
  assert.match(src, /BUTTON_TONE\.primary/);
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
  for (const href of ["/privacy", "/terms", "/docs", "/about", "/share-markdown-with-ai", "/convert-and-share-markdown", "/compare"]) assert.ok(internalLinks(src).includes(href), href);
  assert.match(src, /href(?:=|: )"https:\/\/github\.com\/urbanmorph\/mdshare"/);
  assert.doesNotMatch(src, /text-(xs|sm)\b/, "footer text is at least 16 px");
});

test("pages share one width and the new type scale", () => {
  const css = read("src/styles/globals.css");
  for (const name of ["type-display", "type-title", "type-lead", "type-body"]) assert.match(css, new RegExp(`@utility ${name} \\{`), name);
  // the h1 is Geist Mono, which is wider than Geist: up to 72 px on a desktop; never under 16 px body text
  assert.match(css, /@utility type-display \{[^}]*font-size: clamp\([^,]+, [^,]+, 3\.125rem\)/);
  assert.match(css, /@utility type-body \{[^}]*font-size: clamp\(1\.0625rem/);
  for (const file of [HEADER, FOOTER, LAYOUT]) assert.match(read(file), /max-w-\[1240px\]/, file);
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

// Sathya, on seeing the first redesigned page: "the old site had one more font to give a tech feel".
test("headings on the site's own pages are Geist Mono, as before the redesign; documents keep their own", () => {
  const css = read("src/styles/globals.css");
  assert.match(css, /:is\(h1, h2, h3\):not\(\.doc-prose \*\) \{ font-family: var\(--font-mono\), var\(--font-sans\);/);
});
