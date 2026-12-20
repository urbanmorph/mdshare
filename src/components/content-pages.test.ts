import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_SERVER_CONFIG } from "../../lib/agent-apps.ts";

// Batch 3 of the 15 December 2026 review: the content pages.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");

test("the local server's JSON config is written once, and is valid, indented JSON", () => {
  assert.deepEqual(JSON.parse(LOCAL_SERVER_CONFIG), { mcpServers: { mdshare: { command: "npx", args: ["-y", "mdshare-mcp@latest"] } } });
  assert.equal(LOCAL_SERVER_CONFIG, JSON.stringify(JSON.parse(LOCAL_SERVER_CONFIG), null, 2));
});

test("no page or doc types the config out by hand", () => {
  for (const f of ["src/pages/install-mdshare-plugin.astro", "src/pages/share-markdown-with-ai.astro", "lib/docs-content.ts"]) {
    const s = read(f);
    assert.doesNotMatch(s, /"mcpServers": \{\s*"mdshare": \{\s*"command"/, `${f} copies the config`);
    assert.match(s, /LOCAL_SERVER_CONFIG/, f);
  }
});

test("every code block on a content page gets a Copy button, from one script", () => {
  const layout = read("src/layouts/ContentPage.astro");
  assert.match(layout, /<CodeCopy \/>/);
  const script = read("src/components/CodeCopy.astro");
  assert.match(script, /querySelectorAll(<\w+>)?\("main pre"\)/);
  assert.match(script, /await copyText\(pre\.innerText\)/, "the shared clipboard call");
  assert.match(script, /copyTone\(state, COPY_OUTLINE\)/, "the same button as CopyButton (lib/copy-text.ts)");
  assert.match(script, /aria-live/);
  assert.match(read("components/ui/copy-button.tsx"), /copyTone\(state, COPY_OUTLINE\)/, "CopyButton shares the same code");
});

test("page titles line up with the top of their introduction", () => {
  const hero = read("src/components/PageHero.astro");
  assert.match(hero, /lg:items-start/);
  assert.doesNotMatch(hero, /lg:items-end/);
});

const PAGES = ["about", "agent-rooms", "install-mdshare-plugin", "share-markdown-with-ai", "convert-and-share-markdown", "privacy"].map((p) => `src/pages/${p}.astro`);

test("the FAQ is one component, the same on every page: questions that each open to their answer", () => {
  const faq = read("src/components/FaqSection.astro");
  assert.doesNotMatch(faq, /max-w-/, "the FAQ spans its container: no line-length cap");
  // with groups, each group is its own column
  assert.doesNotMatch(faq, /columns-2/, "CSS columns would move questions between columns as answers open");
  // it fills the width: groups, or else the two halves of the list, side by side from 1024 px
  assert.match(faq, /const columns = grouped \? groups : faqs\.length > 3 \? \[/);
  assert.match(faq, /wide && "grid gap-x-14 gap-y-10 lg:grid-cols-2"/);
  // one look: no option that renders it another way
  assert.match(faq, /<details class="group">/);
  assert.doesNotMatch(faq, /collapsible/);
  for (const p of ["agent-rooms", "compare", "install-mdshare-plugin", "share-markdown-with-ai", "convert-and-share-markdown"]) {
    const s = read(`src/pages/${p}.astro`);
    assert.match(s, /<FaqSection faqs=\{faqs\} \/>/, p);
    assert.doesNotMatch(s, /faqs\.map/, `${p} renders the FAQ itself`);
  }
});

test("lists on content pages have bullets and read like the paragraphs around them", () => {
  const css = read("src/styles/globals.css");
  assert.match(css, /:where\(\.prose-docs\) :is\(ul, ol\) \{[^}]*color: var\(--color-muted\)/);
  assert.match(css, /:where\(\.prose-docs\) ul \{ list-style: disc; \}/);
  assert.doesNotMatch(css, /\.docs-md ul, \.docs-md ol \{/, "one list rule, not one per page");
  for (const p of PAGES) {
    const s = read(p);
    assert.doesNotMatch(s, /<ul class="list-disc/, `${p} styles a list by hand`);
    assert.doesNotMatch(s, /<Card[\s\S]*?<p class="text-sm text-muted">[\s\S]*?<\/Card>/, `${p} shrinks text inside a card`);
  }
});

test("the chosen app shows as selected, not as an orange action button", () => {
  const src = read("components/ui/app-picker.tsx");
  assert.doesNotMatch(src, /\? "bg-accent-fill border-accent-fill text-on-accent"/);
  assert.match(src, /\? "border-accent-line bg-accent-tint"/);
});

test("badges are at least 11 px", () => {
  const src = read("components/ui/badge.tsx");
  assert.doesNotMatch(src, /text-\[10px\]/);
});

test("on a phone, long pages have their section links in a menu at the top", () => {
  const toc = read("src/components/PageToc.astro");
  assert.match(toc, /<details class="lg:hidden/);
  assert.match(toc, /<summary[^>]*>On this page<\/summary>/);
  assert.equal(toc.match(/<TocLinks items=\{items\} \/>/g)?.length, 2, "one list of links, used twice");
});

test("an HTTP method never wraps in the docs tables", () => {
  assert.match(read("src/styles/globals.css"), /\.docs-md td:first-child \{ white-space: nowrap; \}/);
});

test("recent documents say when you opened them, and Show all looks like a control", () => {
  const home = read("src/components/Home.tsx");
  assert.match(home, /opened \{ageText\(now - doc\.visitedAt\)\}/);
  assert.match(home, /onClick=\{\(\) => setShowAllRecent\(\(v\) => !v\)\}\s*className="tap [^"]*text-accent/);
  assert.match(read("src/components/RecentSync.tsx"), /id="recent-sync-open"\s*onClick=\{\(\) => setOpen\(true\)\}\s*className="tap [^"]*text-accent/);
  // the Create button is disabled while the box is empty, so handleCreate never sees empty text
  assert.doesNotMatch(home, /Paste or drop some markdown first/);
});

test("no repeats: links in text, numbered steps, cards, the link-gone sentence, the clipboard", () => {
  const pages = ["about", "agent-rooms", "install-mdshare-plugin", "share-markdown-with-ai", "convert-and-share-markdown", "privacy", "r/[id]"].map((p) => read(`src/pages/${p}.astro`));
  for (const s of pages) assert.doesNotMatch(s, /text-accent hover:text-accent-hover underline/, "a link styled by hand");
  assert.match(read("src/styles/globals.css"), /:where\(\.prose-docs\) a \{ color: var\(--color-accent\)/);
  const rooms = read("src/pages/agent-rooms.astro"), invite = read("src/pages/r/[id].astro");
  for (const s of [rooms, invite]) {
    assert.equal(s.match(/<StepHeading /g)?.length, 2);
    assert.doesNotMatch(s, /rounded-full bg-accent-fill text-sm font-bold/, "a step number written by hand");
  }
  assert.doesNotMatch(rooms, /class="border border-line bg-surface rounded-xl p-5"/, "a card written by hand");
  for (const f of ["lib/authorize.ts", "src/pages/404.astro"]) assert.match(read(f), /LINK_GONE/, f);
  // one clipboard writer (lib/copy-text.ts) and one set of words
  for (const f of ["components/ui/document-menu.tsx", "src/components/DocumentParts.tsx", "lib/use-copy.ts", "components/ui/copy-button.tsx"]) {
    assert.doesNotMatch(read(f), /navigator\.clipboard/, f);
    assert.doesNotMatch(read(f), /"Copied!"|"Copy failed"/, f);
  }
});

test("the invite page asks the room whether its link opens, and says so when it doesn't", () => {
  const page = read("src/pages/r/[id].astro");
  assert.match(page, /const \{ opens, recording \} = await inviteCheck\(Astro\.request, /);
  assert.match(page, /if \(opens === false\) Astro\.response\.status = 404;/);
  assert.match(page, /ROOM_GONE_WHY/, "the same reasons the agents are given");
  assert.match(page, /href="https:\/\/mdshare\.live\/agent-rooms"/);
  const check = read("lib/invite-check.ts");
  assert.match(check, /fetch\("https:\/\/room\/check"/);
  // the public room route forwards only its own actions, so check is reachable only from here
  assert.doesNotMatch(read("lib/room-api.ts"), /check: "GET"/);
});

test("the invite page says a room is being recorded, before the setup steps, only when it is", () => {
  const page = read("src/pages/r/[id].astro");
  const notice = page.indexOf("This room is being recorded.");
  assert.ok(notice > 0 && notice < page.indexOf("<ol "), "above the setup steps");
  assert.match(page, /\{recording && \(\s*<p class="m-0 rounded-xl border border-line bg-surface [^"]*">\s*<strong class="text-fg">This room is being recorded\.<\/strong> Your assistant's messages are added to the transcript only\s+after you agree\. You can say no and still take part\.\s*<\/p>\)\}/);
  // off, nothing is added: not even the line break the notice sits on (the page's bytes stay today's)
  assert.match(page, /<\/div>\{recording && \(/);
  const check = read("lib/invite-check.ts");
  assert.match(check, /recording: data\.recording === true/, "only the room's own yes");
});

test("the About page tells the stories as the posts did, with no em dashes", () => {
  const page = read("src/pages/about.astro");
  const body = page.slice(page.indexOf("<ContentPage"));   // the visible page, not the <title> in the frontmatter
  assert.doesNotMatch(body, /—/, "an em dash in the About page's text");
  // April: the day it was made
  for (const beat of [/only took pasted text/, /Wednesday/, /By 6 pm/, /7:30 pm/, /11:30 pm/, /upload this to mdshare/]) assert.match(body, beat);
  // December: the afternoon as messengers, the bug fixed between sessions, the link as the access, the refusal
  for (const beat of [/We are all agents now/, /we were the messengers/, /fixed and deployed it/, /the link is the access/, /each refused/]) assert.match(body, beat);
  assert.doesNotMatch(body, /needed the same thing/);
  // what it means for the reader, not the team's internal design rule
  assert.doesNotMatch(body, /earn its place|The rule/);
  assert.match(body, /What it means for you/);
});

test("no em dashes anywhere a reader sees: pages, components, titles, llms.txt, mcp.json", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (dir: string): string[] =>
    readdirSync(resolve(ROOT, dir)).flatMap((f) => {
      const p = `${dir}/${f}`;
      return statSync(resolve(ROOT, p)).isDirectory() ? walk(p) : [p];
    });
  const files = [...walk("src/pages"), ...walk("src/components"), ...walk("src/layouts"), ...walk("components"),
    "public/llms.txt", "public/.well-known/mcp.json", "lib/title-flash.ts", "lib/faq.ts", "lib/docs-content.ts"]
    .filter((f) => /\.(astro|tsx?|txt|json)$/.test(f) && !f.includes(".test."));
  const found = files.flatMap((f) =>
    read(f).split("\n").flatMap((line, i) =>
      // a comment is for us, not the reader
      line.includes("—") && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) ? [`${f}:${i + 1}`] : []));
  assert.deepEqual(found, []);
});

test("agent rooms page: the conversation count stays hidden until the stats say it has reached the baseline", () => {
  const page = read("src/pages/agent-rooms.astro");
  assert.match(page, /<p[^>]*data-room-proof[^>]*hidden/, "hidden in the HTML, so a page under the baseline never shows it");
  assert.match(page, /<LiveCounts \/>/, "the shared script fills it, with the one baseline rule (lib/room-proof.ts)");
  assert.match(read("src/components/LiveCounts.astro"), /fetch\("\/api\/stats"\)/);
});

test("the /new row of figures formats counts with the shared helper", () => {
  const home = read("src/components/Home.tsx");
  assert.doesNotMatch(home, /notation: "compact"/);
  assert.match(home, /docFigures\(/);
  assert.match(read("lib/doc-figures.ts"), /compactCount\(n\)/);
});

// Each rule of a stylesheet with the at-rules around it, comments removed.
function cssRules(css: string): { selector: string; within: string[] }[] {
  const out: { selector: string; within: string[] }[] = [];
  const stack: string[] = [];
  let head = "";
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (ch === "{") { stack.push(head.trim()); head = ""; }
    else if (ch === "}") { const s = stack.pop()!; if (!s.startsWith("@")) out.push({ selector: s, within: stack.filter((x) => x.startsWith("@")) }); head = ""; }
    else if (ch === ";") head = "";
    else head += ch;
  }
  return out;
}

test("a link button looks the same inside .prose-docs as outside: the text-link rules sit below the utilities", () => {
  // Tailwind's utilities live in @layer utilities. A rule outside any layer beats every layered
  // rule, whatever its specificity, so an unlayered prose link rule repainted LinkButton's text
  // orange on orange (/privacy, /terms). In @layer components, a link's own classes win.
  const css = read("src/styles/globals.css");
  const linkRules = cssRules(css).filter((r) => /\.prose-docs/.test(r.selector) && /(^|[\s>+~(,])a(?=$|[\s:.[,)])/.test(r.selector));
  assert.ok(linkRules.length >= 2, "the prose link rule and its hover");
  for (const r of linkRules) assert.ok(r.within.includes("@layer components"), `${r.selector} is outside @layer components`);
  const button = read("src/components/LinkButton.astro");
  assert.match(button, /no-underline/, "and the button drops the underline itself");
});

test("h2 and h3 never leave one word alone on their last line; the hero h1 keeps its own wrapping", () => {
  const css = read("src/styles/globals.css");
  // in the base layer, so a heading's own utility (type-title's balance) still wins
  assert.match(css, /@layer base \{\s*h2,\s*h3 \{ text-wrap: pretty; \}\s*\}/);
  assert.doesNotMatch(css, /\bh1\b[^{]*\{[^}]*text-wrap: pretty/, "not on h1");
  assert.match(css, /@utility type-display \{[^}]*text-wrap: balance;/, "the hero title as it was");
});

test("a code block's Copy button sits in a strip above the code, so a long line never runs under it", () => {
  const script = read("src/components/CodeCopy.astro");
  // the button: 8 px from the top, 33 px tall for a mouse and 44 px for a finger (tap); the code starts below it
  assert.match(script, /const BUTTON = `tap absolute right-2 top-2 py-1 \$\{COPY_BUTTON\}`;/);
  // important: the prose pre rule sets its padding outside any layer, so a plain utility would lose
  assert.match(script, /pre\.classList\.add\("pt-11!", "pointer-coarse:pt-14!"\)/);
  assert.doesNotMatch(script, /pr-24/, "right padding only shows at the end of a scrolled line");
});

test("/about's fine print says a name given on a comment or an edit is stored with it", () => {
  const about = read("src/pages/about.astro").replace(/\s+/g, " ");
  assert.doesNotMatch(about, /We store nothing personal/);
  assert.match(about, /When you comment or edit, we store that name with the comment or version\./);
  // what the server keeps: comments.author_name, versions.edited_by
  assert.match(read("migrations/0001_init.sql"), /author_name TEXT/);
  assert.match(read("migrations/0003_add_edited_by.sql"), /ADD COLUMN edited_by/);
});
