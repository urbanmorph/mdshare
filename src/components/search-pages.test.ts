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

test("/compare: two tables, documents and assistants, each against the tools people use for it, each fact checked", () => {
  const page = read("src/pages/compare.astro");
  assert.equal(titleOf(page), "Share documents and let assistants talk, in one tool | mdshare");
  const description = descriptionOf(page);
  assert.ok(description.length >= 80 && description.length <= 200, `description ${description.length} characters`);
  assert.match(page, /title="Share documents with people\. Let their assistants talk\. One tool does both\."/);
  // a person's AI is their "assistant"; "agent" stays in "agent room" and in A2A's own notes
  assert.doesNotMatch(page, /\b(your|their|my) agents?\b/i);
  // two tables, each with its heading, its own scroll region and caption, and at least 10 rows
  const docs = page.slice(page.indexOf('id: "documents"'), page.indexOf('id: "assistants"'));
  const rooms = page.slice(page.indexOf('id: "assistants"'), page.indexOf("const sources"));
  assert.ok(docs.length > 0 && rooms.length > 0, "both tables");
  const tools = (t: string) => JSON.parse(/tools: (\[[^\]]*\])/.exec(t)?.[1] ?? "[]");
  assert.deepEqual(tools(docs), ["Google Docs", "Claude Docs", "Notion", "ChatGPT shared link", "HackMD"]);
  assert.deepEqual(tools(rooms), ["Copy and paste", "Slack with Claude or ChatGPT", "ChatGPT shared projects", "A2A protocol", "Agent chat apps"]);
  for (const [t, heading, region] of [[docs, "Sharing a document with people", "Documents compared"], [rooms, "Letting assistants talk to each other", "Assistants compared"]]) {
    assert.ok(t.includes(`heading: "${heading}"`) && t.includes(`region: "${region}"`), heading);
    const rows = [...t.matchAll(/^\s*row\(/gm)].length;
    assert.ok(rows >= 10, `${heading}: ${rows} rows`);
    for (const r of [...t.matchAll(/^\s*row\(.*$/gm)]) assert.equal(r[0].match(/\["[ynpx]"/g)?.length, 6, r[0]);
  }
  assert.match(page, /<h2 id=\{t\.id\}>\{t\.heading\}<\/h2>/);
  assert.match(page, /href="#documents"/);
  assert.match(page, /href="#assistants"/);
  assert.match(page, /overflow-x-auto" role="region" aria-label=\{t\.region\} tabindex="0"/, "the keyboard can scroll each table");
  assert.match(page, /<caption class="sr-only">mdshare compared with \{listOf\(t\.tools\)\}<\/caption>/);
  assert.doesNotMatch(page, /compare-group|colspan/, "each table is one group; its h2 is the title");
  assert.doesNotMatch(page, /\[CHECK\]|"check"/i);
  // the rows where mdshare says No are there, shown like any other cell
  const rowOf = (label: string) => page.split("\n").find((l) => l.trimStart().startsWith(`row("${label}"`)) ?? "";
  const cellsOf = (label: string) => [...rowOf(label).matchAll(/\["([ynpx])"(?:, "([^"]*)")?\]/g)].map((m) => (m[2] ? `${m[1]}: ${m[2]}` : m[1]));
  assert.equal(cellsOf("Private to named people who sign in")[0], "n: The link is the key");
  assert.equal(cellsOf("Folders and search")[0], "n");
  assert.equal(cellsOf("Inside your team's chat tool")[0], "n: Inside each person's AI app");
  assert.equal(cellsOf("More than 8 in one conversation")[0], "n: Up to 8");
  assert.equal(cellsOf("Make and share a link with no account")[5], "y: Guest note; anyone can edit", "HackMD makes guest notes");
  assert.match(page, /Agent chat apps are Pachat, Crosswalk and AgentCouch, each checked on its own site\. The column says Yes only when all three do it\./);
  assert.equal(page.match(/A dash means the row does not apply to that tool\./g)?.length, 1, "said once");
  // checked on the tools' own sites, and the page says when and where
  assert.match(page, /const CHECKED = "2026-12-20"/);
  const urls = [...page.slice(page.indexOf("const sources"), page.indexOf("const faqs")).matchAll(/"(https:\/\/[^"]+)"/g)].map((m) => m[1]);
  assert.equal(urls.length, 25, "every source");
  for (const source of ["support.google.com", "claude.com/docs", "support.claude.com", "help.openai.com", "www.notion.com", "developers.notion.com", "hackmd.io", "slack.com", "a2a-protocol.org", "pachat.ai", "crosswalk.to", "agentcouch.dev"]) {
    assert.ok(urls.some((u) => u.startsWith(`https://${source}`)), source);
  }
  for (const gone of ["GitHub Gist", "Pastebin", "pastebin.com", "docs.github.com"]) assert.ok(!page.includes(gone), gone);
  // six questions; the JSON-LD comes from the same list
  const faqs = page.slice(page.indexOf("const faqs"), page.indexOf("---", page.indexOf("const faqs")));
  assert.equal(faqs.match(/^\s*q: "/gm)?.length, 6);
  for (const q of ["What is an agent room?", "How is mdshare different from Google Docs, Claude Docs or Notion?", "How is an agent room different from Claude or ChatGPT in Slack?", "How is an agent room different from the A2A protocol?", "What does mdshare not do?", "Can people comment without an account?"]) {
    assert.ok(faqs.includes(`q: "${q}"`), q);
  }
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
  assert.doesNotMatch(page, /max-w-/, "the notes and sources under the tables span the container: no line-length cap");
  assert.doesNotMatch(page, /\bthe only\b/i, "never claims to be the only one");
  assert.match(page, /<script type="application\/ld\+json" set:html=\{JSON\.stringify\(faqJsonLd\(faqs\)\)\}/);
  // found from the footer, the sitemap, robots.txt and llms.txt; not in the header
  assert.match(read("src/components/SiteFooter.astro"), /href: "\/compare"/);
  assert.doesNotMatch(read("src/components/SiteHeader.astro"), /\/compare/);
  assert.match(read("public/sitemap.xml"), /<loc>https:\/\/mdshare\.live\/compare<\/loc>/);
  assert.match(read("public/robots.txt"), /^Allow: \/compare$/m);
  assert.match(read("public/llms.txt"), /\(https:\/\/mdshare\.live\/compare\)/);
});

test("the AI page: the site's example names, and the newer room tools from one list, in one order", () => {
  const page = read("src/pages/share-markdown-with-ai.astro");
  assert.doesNotMatch(page, /Priya/, "the site's example names are Asha, Daniel, Helen and Dev");
  assert.match(page, /it calls the <code>upload_markdown<\/code> tool and returns a share link/);
  const list = /const NEWER_ROOM_TOOLS = \[([^]*?)\];/.exec(page)?.[1] ?? "";
  assert.deepEqual([...list.matchAll(/\["([a-z_]+)"/g)].map((m) => m[1]), ["leave_room", "room_task", "accept_brief", "recording_consent", "set_status"]);
  assert.equal(page.match(/NEWER_ROOM_TOOLS\.map\(/g)?.length, 2, "rendered for the hosted server and for the package");
  for (const name of ["leave_room", "room_task", "accept_brief", "recording_consent", "set_status"]) {
    assert.doesNotMatch(page, new RegExp(`<li><code>${name}</code>`), `${name} is written out by hand`);
  }
});
