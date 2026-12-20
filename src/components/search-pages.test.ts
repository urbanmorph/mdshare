// Search: what each page's title and description say, so people searching find it (Search Console,
// 18 Nov to 15 Dec 2026), and the convert page's recipes, each run before it was published.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STYLESHEET, contrast, declarations, themeTokens } from "../../lib/test-theme-tokens.ts";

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

test("the home page says there is no account, and every page links the page for AI apps", () => {
  assert.match(read("src/pages/index.astro"), /No account/);
  assert.match(read("src/components/SiteFooter.astro"), /href: "\/share-markdown-with-ai"/);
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
  assert.match(page, /const CHECKED = "2026-12-20"/);
  for (const source of ["docs.github.com", "github.com/github/github-mcp-server", "hackmd.io", "pastebin.com", "a2a-protocol.org", "hackmd.io/pricing", "docs.github.com/en/rest/gists/comments"]) {
    assert.ok(page.includes(`https://${source}`), source);
  }
  // the cells corrected on 2026-12-20 (supporting-docs/refactor/compare-research.md, Part 1)
  const rowOf = (label: string) => page.split("\n").find((l) => l.trimStart().startsWith(`row("${label}"`)) ?? "";
  const cellsOf = (label: string) => [...rowOf(label).matchAll(/\["([ynpx])"(?:, "([^"]*)")?\]/g)].map((m) => (m[2] ? `${m[1]}: ${m[2]}` : m[1]));
  assert.equal(rowOf("Share as a link, with no account"), "", "the row says who needs no account");
  assert.equal(cellsOf("Make and share a link with no account")[2], "y: Guest note; anyone can edit", "HackMD makes guest notes");
  assert.deepEqual(cellsOf("Your agent reads the comments").slice(1, 3), ["p: API only, not its MCP server", "p: API only, not its MCP server"], "Gist and HackMD alike");
  assert.equal(cellsOf("No account needed for the agents")[3], "n: The key needs an account", "Pastebin");
  assert.equal(cellsOf("A record people can read, only if each sender agrees")[5], "p: In each person's own chat", "copy and paste");
  // A2A is not a document tool: a dash (does not apply) in the sharing rows, not a No
  const a2a = ["Make and share a link with no account", "Shows markdown formatted", "Comments on the exact words", "Edit together, changes show live", "Version history", "Your agent shares a file as a link", "Your agent reads the comments"];
  for (const label of a2a) assert.equal(cellsOf(label)[4], "x", `A2A: ${label}`);
  assert.equal(page.match(/\["x"\]/g)?.length, a2a.length, "the dash only where the row does not apply");
  assert.doesNotMatch(page, /Not for documents/);
  assert.match(page, /A dash means the row does not apply to that tool\./);
  // an icon for each mark, its word for screen readers, and a key that shows all four with their words
  const mark = read("src/components/CompareMark.astro");
  assert.match(mark, /aria-hidden="true"/);
  assert.match(mark, /currentColor/);
  assert.match(mark, /sr-only/);
  for (const word of ["Yes", "No", "Partly", "Does not apply"]) assert.ok(mark.includes(`"${word}"`), word);
  assert.match(page, /<CompareMark mark=\{mark\} \/>/, "each cell shows the icon");
  assert.doesNotMatch(page, /\{SAY\[mark\]\}/, "no visible Yes/No word in the cells");
  for (const m of ["y", "p", "n", "x"]) assert.match(page, new RegExp(`<CompareMark mark="${m}" visible />`), `the key shows ${m}`);
  // the icon colours reach 3:1 (non-text), the notes 4.5:1, on the page and in the mdshare column, both modes
  const CSS = STYLESHEET();
  const DARK = themeTokens(CSS);
  const LIGHT = new Map([...DARK, ...declarations(CSS, '[data-mode="light"]', "color-")]);
  const colours = [...mark.matchAll(/text-([a-z-]+)/g)].map((m) => m[1]).filter((c) => DARK.has(c));
  assert.ok(colours.length >= 3, `mark colours: ${colours}`);
  for (const [mode, t] of [["dark", DARK], ["light", LIGHT]] as const) {
    for (const bg of ["canvas", "surface"]) {
      for (const c of colours) assert.ok(contrast(t.get(c)!, t.get(bg)!) >= 3, `${mode}: ${c} on ${bg}`);
      assert.ok(contrast(t.get("muted")!, t.get(bg)!) >= 4.5, `${mode}: notes on ${bg}`);
    }
  }
  // type size and reading: 16 px labels, 14 px notes, the label column fixed while the rest scrolls
  const table = CSS.slice(CSS.indexOf("table.compare"), CSS.indexOf("/* Lists on every .prose-docs page"));
  assert.ok(CSS.indexOf("table.compare") > CSS.indexOf(".prose-docs td {"), "after the .prose-docs td rule");
  assert.match(table, /table\.compare \{[^}]*font-size: 1rem/);
  assert.match(table, /vertical-align: top/);
  assert.match(table, /position: sticky;[^}]*left: 0/);
  assert.match(page, /<span class="block[^"]*text-sm[^"]*text-muted[^"]*">\{note\}/, "notes at 14 px, muted");
  // the scroll box holds the cells' positioned sr-only words, so they never widen the page on a phone
  assert.match(page, /<div class="relative[^"]*overflow-x-auto"[^>]*>\s*<table class="compare">/);
  assert.match(page, /<caption class="sr-only">/);
  assert.match(page, /<th scope="row"/);
  assert.match(page, /<p class="[^"]*max-w-lg">\s*As each tool works/, "the sources line stays about 75 characters");
  assert.doesNotMatch(page, /\bthe only\b/i, "never claims to be the only one");
  assert.match(page, /<script type="application\/ld\+json" set:html=\{JSON\.stringify\(faqJsonLd\(faqs\)\)\}/);
  // the sideways-scrolling box can be reached and scrolled with the keyboard
  assert.match(page, /overflow-x-auto" role="region" aria-label="Comparison table" tabindex="0"/);
  // found from the footer, the sitemap, robots.txt and llms.txt; not in the header
  assert.match(read("src/components/SiteFooter.astro"), /href: "\/compare"/);
  assert.doesNotMatch(read("src/components/SiteHeader.astro"), /\/compare/);
  assert.match(read("public/sitemap.xml"), /<loc>https:\/\/mdshare\.live\/compare<\/loc>/);
  assert.match(read("public/robots.txt"), /^Allow: \/compare$/m);
  assert.match(read("public/llms.txt"), /\(https:\/\/mdshare\.live\/compare\)/);
});
