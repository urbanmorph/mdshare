import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Batch 2 of the 15 December 2026 review: touch targets, the phone menu, fonts, caching and
// the home page's layout shift.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const CSS = read("src/styles/globals.css");

test("one utility gives a finger 44 × 44 px; a mouse keeps the compact size", () => {
  assert.match(CSS, /@utility tap \{\s*min-height: 1\.5rem;[^\n]*\n\s*@media \(pointer: coarse\) \{\s*min-height: 2\.75rem;\s*min-width: 2\.75rem;/);
});

test("no control has both tap and a min-h class (the min-h class would win and undo tap)", () => {
  const files = ["src/components/SiteHeader.astro", "src/components/SiteFooter.astro", "src/components/DocumentParts.tsx", "components/ui/document-menu.tsx", "src/components/DocumentView.tsx", "src/components/Home.tsx", "src/components/RecentSync.tsx", "src/components/LinkButton.astro", "src/components/TocLinks.astro", "src/components/PageToc.astro", "src/components/CodeCopy.astro", "components/editor/comment-sidebar.tsx", "components/ui/link-manager.tsx"];
  for (const f of files) assert.doesNotMatch(read(f), /\btap\b[^"`]*\bmin-h-|\bmin-h-[^"`]*\btap\b/, f);
});

test("every small control on a phone uses it", () => {
  const uses: [string, RegExp][] = [
    ["src/components/SiteHeader.astro", /<a href="\/" class="tap /],
    ["src/components/SiteFooter.astro", /const LINK = "tap /],
    ["lib/button-tones.ts", /export const panelButton = \(open: boolean\) =>\s*`tap /],
    ["src/components/DocumentParts.tsx", /<a href="\/" className="tap /],
    ["src/components/DocumentParts.tsx", /setEditing\(true\);\s*\}\}\s*className="tap /],
    ["components/ui/document-menu.tsx", /aria-label="More"\s*title="More"\s*className="tap /],
    ["src/components/DocumentView.tsx", /aria-label="Close panel"\s*className="tap /],
    ["src/components/Home.tsx", /href=\{apiUrl\(`\/d\/\$\{encodeURIComponent\(doc\.id\)\}`, doc\.key\)\}\s*className="tap /],
    ["src/components/Home.tsx", /onClick=\{\(\) => setShowAllRecent\(\(v\) => !v\)\}\s*className="tap /],
    ["src/components/RecentSync.tsx", /id="recent-sync-open"\s*onClick=\{\(\) => setOpen\(true\)\}\s*className="tap /],
  ];
  for (const [file, re] of uses) assert.match(read(file), re, file);
});

test("button colours live in one place; link buttons are one component", () => {
  const tones = read("lib/button-tones.ts");
  for (const v of ["primary", "secondary", "quiet"]) assert.match(tones, new RegExp(`${v}: "`), v);
  const button = read("src/components/LinkButton.astro");
  assert.match(button, /BUTTON_TONE\[tone\]/);
  assert.match(button, /"tap /);
  for (const page of ["src/pages/404.astro", "src/pages/privacy.astro", "src/pages/docs/index.astro"]) {
    const s = read(page);
    assert.match(s, /<LinkButton /, page);
    assert.doesNotMatch(s, /inline-block px-5 py-2\.5/, `${page} still copies the button classes`);
  }
  // no other file spells out the primary colours
  const files = ["src/components/Home.tsx", "src/components/SiteHeader.astro", "components/ui/copy-button.tsx", "components/ui/link-manager.tsx", "components/editor/comment-sidebar.tsx"];
  for (const f of files) assert.doesNotMatch(read(f), /hover:bg-accent-fill-hover/, `${f} copies the primary colours`);
});

test("the phone menu closes on Escape, on a tap outside, and after choosing a link", () => {
  const src = read("src/components/SiteHeader.astro");
  assert.match(src, /<details data-menu /);
  // is:inline (its hash is in the CSP), so plain JavaScript
  assert.match(src, /<script is:inline>[\s\S]*e\.key === "Escape"[\s\S]*!menu\.contains\(e\.target\)[\s\S]*closest\("a"\)[\s\S]*<\/script>/);
});

test("fonts: Latin subsets; Geist and, except on a document, Geist Mono are preloaded", () => {
  const fonts = readdirSync(resolve(ROOT, "public/fonts"));
  for (const f of ["Geist-Latin.woff2", "GeistMono-Latin.woff2"]) assert.ok(fonts.includes(f), f);
  const layout = read("src/layouts/Layout.astro");
  assert.match(layout, /rel="preload" href="\/fonts\/Geist-Latin\.woff2"/);
  assert.equal(layout.match(/rel="preload"[^>]*as="font"/g)?.length, 2, "Geist, and Geist Mono for the headings");
  // the site's headings are mono and the headline is the first thing read; a document's headings are not
  assert.match(layout, /\{monoPreload && <link rel="preload" href="\/fonts\/GeistMono-Latin\.woff2" as="font" type="font\/woff2" crossorigin \/>\}/);
  assert.match(read("src/pages/d/[id].astro"), /<Layout[^>]*\smonoPreload=\{false\}/);
  // the subset covers Latin; the full file stays for other scripts and loads only when a page needs it
  assert.match(CSS, /src: url\("\/fonts\/Geist-Latin\.woff2"\)[^}]*unicode-range: U\+0000-00FF/);
  assert.match(CSS, /src: url\("\/fonts\/Geist-Variable\.woff2"\)/);
  assert.ok(existsSync(resolve(ROOT, "scripts/brand/subset-fonts.sh")), "how to remake the subsets");
});

test("files whose names change with their content are cached for a year; fonts and icons for 30 days", () => {
  const headers = read("public/_headers");
  assert.match(headers, /\n\/_astro\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  assert.match(headers, /\n\/fonts\/\*\n\s+Cache-Control: public, max-age=2592000/);
});

test("the subsets' unicode-range in the CSS is the one the subset script uses", () => {
  const script = read("scripts/brand/subset-fonts.sh");
  const latin = script.match(/LATIN="([^"]+)"/)![1].split(",");
  const ranges = [...CSS.matchAll(/-Latin\.woff2"\)[^}]*unicode-range: ([^;]+);/g)].map((m) => m[1].split(", "));
  assert.equal(ranges.length, 2, "Geist and Geist Mono");
  for (const r of ranges) assert.deepEqual(r, latin);
});

test("the comment sidebar, Share links panel and banners' small controls use tap too", () => {
  const sidebar = read("components/editor/comment-sidebar.tsx");
  assert.match(sidebar, /onClick=\{onClearSelection\}\s*className="tap /, "remove the selection (×)");
  assert.match(sidebar, /toggleResolve\(comment\.id, isResolved\); \}\}\s*className="tap /, "Resolve / Reopen");
  assert.match(sidebar, /setReplyText\(""\); \}\}\s*className="tap /, "Reply");
  assert.match(sidebar, /onClick=\{\(\) => setShowResolved\(!showResolved\)\}\s*className="tap /, "Show resolved");
  assert.match(read("components/ui/link-manager.tsx"), /const smallButton = "tap /);
  assert.equal(read("src/components/DocumentParts.tsx").match(/aria-label="Dismiss" className="tap /g)?.length, 2, "both banners' Dismiss");
});

test("date pickers follow the colour mode (no hard-coded color-scheme)", () => {
  assert.doesNotMatch(read("components/ui/link-manager.tsx"), /\[color-scheme:dark\]/);
});
