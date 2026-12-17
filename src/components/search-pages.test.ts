// Search: what each page's title and description say, so people searching find it (Search Console,
// 18 Nov to 15 Dec 2026), and the convert page's recipes, each run before it was published.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const titleOf = (src: string) => /const title = "([^"]+)"/.exec(src)?.[1] ?? /title="([^"]+\| mdshare)"/.exec(src)?.[1] ?? "";
const descriptionOf = (src: string) => /const description = "([^"]+)"/.exec(src)?.[1] ?? /description="([^"]+)"/.exec(src)?.[1] ?? "";

test("each search page's title says what people search for, and ends with | mdshare", () => {
  const pages: [string, RegExp][] = [
    ["src/pages/agent-rooms.astro", /Claude Code and Codex agents talk to each other/],
    ["src/pages/share-markdown-with-ai.astro", /^Share markdown without an account/],
    ["src/pages/docs/index.astro", /^Markdown sharing API and MCP server reference/],
    ["src/pages/convert-and-share-markdown.astro", /^Convert PDF, Word or a web page to markdown/],
  ];
  for (const [file, want] of pages) {
    const title = titleOf(read(file));
    assert.match(title, want, file);
    assert.match(title, / \| mdshare$/, `${file}: the site's title pattern`);
    assert.ok(title.length <= 75, `${file}: ${title.length} characters, search results cut long titles`);
    const description = descriptionOf(read(file));
    assert.ok(description.length >= 80 && description.length <= 200, `${file}: description ${description.length} characters`);
    assert.doesNotMatch(description, /→|—/, `${file}: no arrows or em dashes`);
  }
});

test("the home page says no account or login, and links to the page for AI apps", () => {
  const index = read("src/pages/index.astro");
  assert.match(index, /No\s+account or login for either\./);
  assert.match(index, /href="\/share-markdown-with-ai"/);
  // the title that holds #1 for "markdown share no login" stays
  assert.match(read("src/layouts/Layout.astro"), /title = "mdshare \| Share markdown with AI, free"/);
});

test("the AI page opens with sharing without an account, then three stories from real use", () => {
  const page = read("src/pages/share-markdown-with-ai.astro");
  assert.match(page, /<p class="lead">\s*<strong>Share markdown without an account:<\/strong>/);
  const uses = page.slice(page.indexOf('id="uses"'), page.indexOf('id="install"'));
  assert.ok(page.indexOf('id="uses"') > 0 && page.indexOf('id="uses"') < page.indexOf('id="install"'), "before the setup steps");
  assert.equal(uses.match(/<h3/g)?.length, 3, "three stories");
});

test("the convert page's recipes: each converter, a command, and the date it was last run", () => {
  const page = read("src/pages/convert-and-share-markdown.astro");
  for (const tool of ["markitdown", "pandoc", "docling", "marker_single", "r.jina.ai"]) assert.ok(page.includes(tool), tool);
  const runs = page.match(/lastRun: "\d{4}-\d{2}-\d{2}"/g) ?? [];
  assert.equal(runs.length, 5, "every recipe says when it was last run");
  // the create API returns admin_url, never share_url or edit_key (src/pages/api/documents.ts)
  assert.doesNotMatch(page, /share_url|edit_key/);
  assert.match(read("src/pages/api/documents.ts"), /admin_url:/);
});

test("/compare: mdshare against markdown sharing tools and agent messaging, in one table, each fact checked", () => {
  const page = read("src/pages/compare.astro");
  assert.equal(titleOf(page), "Share markdown and let agents talk: tools compared | mdshare");
  const description = descriptionOf(page);
  assert.ok(description.length >= 80 && description.length <= 200, `description ${description.length} characters`);
  for (const tool of ["GitHub Gist", "HackMD", "Pastebin", "A2A protocol", "Copy and paste"]) assert.ok(page.includes(`"${tool}"`), tool);
  // every cell says yes, no or partly; nothing left from the mockup's "check" markers
  const rows = [...page.matchAll(/^\s*row\(/gm)].length;
  assert.ok(rows >= 10, `${rows} rows`);
  assert.doesNotMatch(page, /\[CHECK\]|"check"/i);
  // checked on the tools' own sites, and the page says when and where
  assert.match(page, /const CHECKED = "2026-12-17"/);
  for (const source of ["docs.github.com", "github.com/github/github-mcp-server", "hackmd.io", "pastebin.com", "a2a-protocol.org"]) {
    assert.ok(page.includes(`https://${source}`), source);
  }
  assert.doesNotMatch(page, /\bthe only\b/i, "never claims to be the only one");
  assert.match(page, /<script type="application\/ld\+json" set:html=\{JSON\.stringify\(faqJsonLd\(faqs\)\)\}/);
  // found from the footer, the sitemap, robots.txt and llms.txt; not in the header
  assert.match(read("src/components/SiteFooter.astro"), /href: "\/compare"/);
  assert.doesNotMatch(read("src/components/SiteHeader.astro"), /\/compare/);
  assert.match(read("public/sitemap.xml"), /<loc>https:\/\/mdshare\.live\/compare<\/loc>/);
  assert.match(read("public/robots.txt"), /^Allow: \/compare$/m);
  assert.match(read("public/llms.txt"), /\(https:\/\/mdshare\.live\/compare\)/);
});
