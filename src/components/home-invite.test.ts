import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The home page (one headline, one box for paste or drop, the shared header and footer) and
// the room invite page (step 1 folds away, so "Copy the invite" shows without scrolling).

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const HOME = read("src/components/Home.tsx");
const INDEX = read("src/pages/index.astro");
const FOOTER = read("src/components/SiteFooter.astro");
const INVITE = read("src/pages/r/[id].astro");

test("the home page uses the shared layout; the island has no <main> of its own", () => {
  assert.match(INDEX, /<ContentPage\b/);
  assert.doesNotMatch(HOME, /<main\b/);
});

test("one headline: rooms first; the island's own screens use h2", () => {
  assert.equal((INDEX.match(/<h1\b/g) ?? []).length, 1);
  assert.match(INDEX, /<h1 class="[^"]*type-display[^"]*">Your AI and theirs, working in one room\.<\/h1>/);
  assert.doesNotMatch(HOME, /<h1\b/, "the paste box sits under the page's headline");
  assert.match(HOME, /<h2[^>]*>Document created<\/h2>/);
  assert.doesNotMatch(HOME, /aria-label="mdshare pages"/);
  assert.doesNotMatch(HOME, /href="\/privacy"/);
  assert.match(read("src/components/SiteHeader.astro"), /href: "\/agent-rooms"/, "every page, this one too, links agent rooms");
});

test("the home page in order: the static hero, three portraits, the room line, three steps, documents, the paste box", () => {
  const at = (s: string) => {
    const i = INDEX.indexOf(s);
    assert.ok(i > 0, s);
    return i;
  };
  const order = ["</h1>", 'name="asha-desk"', 'name="daniel-workshop"', 'name="helen-kitchen"', 'class="room-line', "<ol", 'id="documents"', 'id="paste"'].map(at);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // a room is never drawn as a chat window on the first screen
  assert.doesNotMatch(INDEX, /<RoomDemo\b|<WhatYouGet\b/);
  assert.doesNotMatch(INDEX, /<script\b/, "no script of its own");
});

test("the hero: Start a room leads to the setup steps; See a room at work to the portraits", () => {
  assert.match(INDEX, /import \{ START_ROOM \} from "..\/..\/lib\/site-links"/);
  assert.match(INDEX, /<a href=\{START_ROOM\}[^>]*>Start a room<\/a>/);
  assert.match(INDEX, /<a href="#rooms"[^>]*>See a room at work<\/a>/);
  assert.match(INDEX, /<section id="rooms"/);
});

test("three portraits, each with a caption: who, where and when, and what their assistant did", () => {
  const figures = [...INDEX.matchAll(/<figure[\s\S]*?<\/figure>/g)].map((m) => m[0]);
  assert.equal(figures.length, 3);
  figures.forEach((f, i) => {
    const who = ["Asha", "Daniel", "Helen"][i];
    // the first is fetched first (photo.test.ts)
    assert.match(f, i === 0 ? /<Photo name="[a-z-]+" sizes=\{PORTRAIT\} eager priority \/>/ : /<Photo name="[a-z-]+" sizes=\{PORTRAIT\} eager \/>/, who);
    assert.match(f, new RegExp(`<figcaption class=\\{CAPTION\\}><strong[^>]*>${who}, [A-Za-z]+, \\d{1,2}:\\d{2}\\.</strong>`), who);
  });
});

test("the room line: drawn once, CSS only, never under reduced motion; its three chips are text", () => {
  assert.match(INDEX, /<div class="room-line[^"]*" aria-hidden="true"/);
  assert.equal(INDEX.match(/class=\{CHIP\}/g)?.length, 3);
  const css = read("src/styles/globals.css");
  assert.match(css, /\.room-line \{[^}]*animation: room-line-draw 1\.6s ease-out 1 both;/, "where the browser can't tie it to scrolling, it draws once at load");
  // it sits below the first screen on most laptops, so it draws as it scrolls into view: no script
  assert.match(css, /@supports \(animation-timeline: view\(\)\) \{\s*\.room-line \{ animation: room-line-draw auto linear both; animation-timeline: view\(\); animation-range: entry 0% cover 40%; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.room-line \{ animation: none; \}/);
  assert.ok(css.indexOf("prefers-reduced-motion: reduce) {\n  .room-line") > css.indexOf("animation-timeline: view(); animation-range"), "reduced motion comes last, so it wins");
  // the site's only animation
  assert.deepEqual([...css.matchAll(/@keyframes ([\w-]+)/g)].map((m) => m[1]).sort(), ["room-line-draw", "room-line-draw-down"]);
});

test("the home page keeps the claims the old one made: your assistant asks first, link permissions, live edits, rooms point at documents", () => {
  assert.match(INDEX, /Your assistant shows you what arrives and acts only when you ask\./);
  assert.match(INDEX, /<h2[^>]*>Three steps\. No account\.<\/h2>/);
  assert.match(INDEX, /Nothing to install for most apps\./);
  const docs = INDEX.slice(INDEX.indexOf('id="documents"'));
  assert.match(docs, /view, comment or edit/);
  assert.match(docs, /as they happen/);
  assert.match(docs, /A room can point to the document/);
});

test("the documents section keeps the working paste box, loaded only when scrolled to", () => {
  const docs = INDEX.slice(INDEX.indexOf('id="documents"'));
  assert.match(docs, /<Photo name="page-notes"/);
  assert.match(docs, /<a href="#paste"[^>]*>Share a document<\/a>/);
  assert.match(docs, /id="paste"[\s\S]*<Home client:visible showStats=\{false\} \/>/);
  assert.equal(INDEX.match(/<Home\b/g)?.length, 1);
});

test("the links that left the home page are in the footer", () => {
  for (const href of ["/docs#vscode", "/docs#obsidian", "/privacy", "/share-markdown-with-ai", "/convert-and-share-markdown"]) {
    assert.ok(FOOTER.includes(`"${href}"`), href);
  }
});

test("one box takes a paste or a dropped file, with a labelled text box and a file button", () => {
  const box = HOME.slice(HOME.indexOf("{/* Paste or drop */}"), HOME.indexOf("{/* End of the box */}"));
  assert.ok(box.length > 0);
  assert.match(box, /onDrop=\{handleDrop\}/);
  assert.match(box, /<label htmlFor="markdown-input"/);
  assert.match(box, /<textarea[\s\S]*?id="markdown-input"/);
  assert.match(box, /<button[^>]*type="button"[^>]*onClick=\{\(\) => fileInputRef\.current\?\.click\(\)\}/);
  assert.match(box, />\s*Choose a \.md file\s*</);
  assert.doesNotMatch(HOME, /Drop zone/, "no second box");
});

test("the Create button says why it is off", () => {
  assert.match(HOME, /aria-describedby=\{content\.trim\(\) \? undefined : "create-hint"\}/);
  assert.match(HOME, /id="create-hint"[^>]*>\s*Paste or drop markdown first\./);
});

test("the invite page folds step 1 into a Choose your app button, before Copy the invite", () => {
  assert.match(INVITE, /<details\b/);
  assert.match(INVITE, /<summary[^>]*>[\s\S]*?Choose your app[\s\S]*?<\/summary>/);
  const details = INVITE.slice(INVITE.indexOf("<details"), INVITE.indexOf("</details>"));
  assert.match(details, /<AppPicker client:load \/>/);
  assert.ok(INVITE.indexOf("</details>") < INVITE.indexOf('label="Copy the invite"'));
});

test("both home-page creates send a Turnstile token when one comes; the script loads on first use, not with the page", () => {
  assert.equal(HOME.match(/\.\.\.\(await createCheck\(\)\)/g)?.length, 1, "in createDocument, which blank and paste both use");
  assert.match(HOME.slice(HOME.indexOf("const handleBlank"), HOME.indexOf("const handleCreate")), /await createDocument\("# Untitled\\n\\n", \{ "X-Source": "blank" \}\)/);
  assert.match(HOME.slice(HOME.indexOf("const handleCreate"), HOME.indexOf("const handleFile")), /await createDocument\(text\)/);
  assert.match(HOME, /turnstileToken\("create", \d+\)/);
  assert.match(HOME, /prepareTurnstile\("create"\)/);
  assert.match(HOME, /\{ once: true \}/);
});

test("/new is the paste box on its own, under the headline the home page used to have", () => {
  const page = read("src/pages/new.astro");
  assert.match(page, /<ContentPage\b/);
  assert.match(page, /canonical="https:\/\/mdshare\.live\/new"/);
  assert.match(page, /<h1[^>]*>Share markdown\. Get a link\.<\/h1>/);
  assert.match(page, /href="\/agent-rooms"/);
  assert.match(page, /<Home client:load \/>/);
  assert.ok(page.indexOf("</h1>") < page.indexOf("<Home client:load />"));
  assert.match(page, /mainClass="[^"]*min-h-\[calc\(100dvh-3\.5rem\)\]/, "the footer starts below the screen");
});

test("every way to start a document leads to /new", () => {
  const header = read("src/components/SiteHeader.astro");
  assert.match(header, /href: "\/new", label: "Documents"/, "the header's Documents link");
  assert.match(read("src/pages/404.astro"), /<LinkButton href="\/new">Make a new document<\/LinkButton>/);
  assert.match(read("public/sitemap.xml"), /<loc>https:\/\/mdshare\.live\/new<\/loc>/);
});

test("docs and search text send people to /new to make a document, not the home page", () => {
  assert.match(read("public/llms.txt"), /\[New document\]\(https:\/\/mdshare\.live\/new\)/);
  assert.doesNotMatch(read("public/llms.txt"), /\[Homepage\]\(https:\/\/mdshare\.live\): upload/);
  const readme = read("README.md");
  assert.match(readme, /Open \[mdshare\.live\/new\]\(https:\/\/mdshare\.live\/new\)/);
  assert.match(readme, /select \*\*Create share links\*\*/, "the button's real label");
  assert.match(HOME, /"Create share links"/);
  assert.doesNotMatch(read("src/pages/privacy.astro"), /on the home page/, "documents are made on /new now");
  const fresh = read("src/pages/new.astro");
  assert.match(fresh, /<ContentPage[^>]*description=/, "its own search description, not the home page's");
});

test("the preview image and the sample prompts tell the home page's story", () => {
  // the site's preview image (public/og.png, made from this template) has the home page's headline
  assert.match(read("scripts/brand/og.html"), /<h1>Share markdown with people\.<br>Let their agents talk\.<\/h1>/);
  assert.match(read("src/layouts/Layout.astro"), /og\.png\?v=3`/, "a new version, so caches fetch the new image");
  // the sentence to say to your agent, and the docs' sample prompt, match the demo, not an old example
  for (const f of ["src/pages/agent-rooms.astro", "lib/docs-content.ts"]) {
    assert.doesNotMatch(read(f), /API limits/, f);
    assert.match(read(f), /request sheet/, f);
  }
});

test("no content moves as you scroll: the scroll reveal is gone, and only the room's line is drawn by scrolling", () => {
  const css = read("src/styles/globals.css");
  assert.doesNotMatch(css, /\.reveal\b/);
  // one exception, asked for on 19 Dec: the orange line draws as it comes into view. It hides no content
  assert.deepEqual(css.match(/[^{}\n]*\{[^{}]*animation-timeline:[^{}]*\}/g)?.map((r) => r.trim().split(" {")[0]), [".room-line"]);
  for (const file of ["src/pages/index.astro", "src/pages/agent-rooms.astro"]) assert.doesNotMatch(read(file), /\breveal\b/, file);
});

test("the new pages reuse the site's parts: no copied styles", () => {
  const fresh = read("src/pages/new.astro");
  assert.match(fresh, /TEXT_LINK/);
  for (const src of [INDEX, fresh]) {
    assert.doesNotMatch(src, /text-accent hover:text-accent-hover underline/, "the link style lives in lib/text-styles.ts");
  }
  // headings use the type scale (globals.css), button colours come from BUTTON_TONE
  assert.equal(INDEX.match(/class="[^"]*type-title/g)?.length, 2, "the steps and documents headings");
  assert.match(INDEX, /BUTTON_TONE\./);
  assert.doesNotMatch(INDEX, /bg-accent-fill px-|"bg-accent-fill font-semibold/, "button colours come from BUTTON_TONE");
});

// Sathya, on the first built page: use the full width, the second font on what reads as code, and the live counts.
test("the hero's headline and intro span the page's width, and the headline is sized to sit on one line of it", () => {
  assert.doesNotMatch(INDEX, /<h1 class="[^"]*max-w-/);
  assert.match(INDEX, /<p class="m-0 type-lead text-fg">/);
  const css = readFileSync(new URL("../styles/globals.css", import.meta.url), "utf8");
  // 40 characters of Geist Mono fit 1160 px at 50 px
  assert.match(css, /@utility type-display \{[^}]*font-size: clamp\(2\.25rem, 3\.4vw, 3\.125rem\)/);
});

test("what reads as code is in Geist Mono: the room's chips, the words you say to your assistant, the step numbers", () => {
  assert.match(INDEX, /const CHIP = "[^"]*\bfont-mono\b/);
  assert.match(INDEX, /say: "Open an mdshare agent room called Budget review with Daniel and Helen\."/);
  assert.match(INDEX, /<p class="[^"]*\bfont-mono\b[^"]*">\{s\.say\}<\/p>/);
  assert.match(INDEX, /<span aria-hidden="true" class="[^"]*\bfont-mono\b[^"]*">\{i \+ 1\}<\/span>/);
});

test("the counts are the live ones, as a strip of figures on the home page: real counts only", () => {
  const strip = INDEX.slice(INDEX.indexOf('aria-label="mdshare in numbers"'), INDEX.indexOf('<section id="setup"'));
  assert.ok(strip.length > 0 && INDEX.indexOf("The orange line is the room.") < INDEX.indexOf('aria-label="mdshare in numbers"'), "after the sentence under the chips, before the steps");
  const items = [...strip.matchAll(/<li\b[\s\S]*?<\/li>/g)].map((m) => m[0]);
  assert.equal(items.length, 4);
  // in order: documents, comments, messages, and rooms opened (hidden until there are 20)
  assert.match(items[0], /<span data-doc-count class=\{FACT_FIGURE\}>4K\+<\/span><span class=\{FACT_LABEL\}>documents created<\/span>/, "a true number shows until the live one arrives");
  assert.match(items[1], /<span data-comment-count class=\{FACT_FIGURE\}>500\+<\/span><span class=\{FACT_LABEL\}>comments made<\/span>/);
  assert.match(items[2], /<span data-message-count class=\{FACT_FIGURE\}>200\+<\/span><span class=\{FACT_LABEL\}>messages passed<\/span>/);
  assert.match(items[3], /<li data-rooms-opened hidden class=\{FACT_ITEM\}><span data-n="rooms" class=\{FACT_FIGURE\}><\/span><span class=\{FACT_LABEL\}>rooms opened<\/span><\/li>/, "hidden in the HTML, so a site under the baseline never shows it");
  // a promise is not a count: "0 accounts" and "0 messages kept" moved to the hero (<Promises />)
  assert.doesNotMatch(strip, /FACT_FIGURE\}>0</);
  assert.doesNotMatch(strip, /exact words|accounts|kept once read/);
  for (const label of strip.matchAll(/<span class=\{FACT_LABEL\}>([^<]*)</g)) assert.ok(label[1].split(" ").length <= 2, `a short label, not a sentence: ${label[1]}`);
  assert.doesNotMatch(strip, /collaborat/i, "a small number beside thousands weakens the row");
  // one strip style, shared with the rooms page
  for (const src of [INDEX, read("src/pages/agent-rooms.astro")]) assert.match(src, /import \{[^}]*FACT_STRIP[^}]*\} from "..\/..\/lib\/text-styles"/);
  assert.match(read("lib/text-styles.ts"), /export const FACT_STRIP = "[^"]*flex-wrap/, "flex, so a hidden item leaves no gap");
  assert.match(read("lib/text-styles.ts"), /export const FACT_ITEM = "[^"]*flex-\[1_1_/, "the items share the row evenly, three or four");
  assert.match(INDEX, /<LiveCounts \/>/);
  const counts = readFileSync(new URL("./LiveCounts.astro", import.meta.url), "utf8");
  assert.match(counts, /fetch\("\/api\/stats"\)/);
  assert.match(counts, /fillCounts\(document, s\)/, "one rule for every figure (lib/live-counts.ts)");
  assert.match(read("lib/live-counts.ts"), /roomsOpened\(/, "the one baseline (lib/room-proof.ts)");
  assert.match(readFileSync(new URL("../pages/agent-rooms.astro", import.meta.url), "utf8"), /<LiveCounts \/>/, "the rooms page uses the same script");
});

// The live figures on 20 December 2026 (https://mdshare.live/api/stats). A fallback shows until the count
// arrives, and when the API fails: it must never claim more than the site has done.
const SEEN = { "data-doc-count": 4248, "data-comment-count": 581, "data-message-count": 228, "data-file-count": 36 };

test("each fallback in both strips is at or below the live count it stands for", async () => {
  const { fallbackFloor } = await import("../../lib/live-counts.ts");
  const pages: [string, string, (keyof typeof SEEN)[]][] = [
    ["home", INDEX, ["data-doc-count", "data-comment-count", "data-message-count"]],
    ["rooms", read("src/pages/agent-rooms.astro"), ["data-message-count", "data-file-count"]],
  ];
  for (const [name, src, attrs] of pages) {
    for (const attr of attrs) {
      const fallback = src.match(new RegExp(`<span ${attr} class=\\{FACT_FIGURE\\}>([^<]+)</span>`))?.[1];
      assert.ok(fallback, `${name}: ${attr}`);
      assert.ok(fallbackFloor(fallback) > 0 && fallbackFloor(fallback) <= SEEN[attr], `${name}: ${attr}: ${fallback} is above ${SEEN[attr]}`);
    }
  }
});

test("under the strip, the apps by name: the ones really used in a room, not a count, from one place on both pages", () => {
  const strip = INDEX.slice(INDEX.indexOf('aria-label="mdshare in numbers"'), INDEX.indexOf('<section id="setup"'));
  const line = "Already used with Claude, Claude Code, OpenAI Codex, Google Antigravity and Devin CLI.";
  const used = read("src/components/UsedWith.astro");
  assert.match(used, new RegExp(`<p class="m-0 [^"]*type-body text-muted">${line.replace(/\./g, "\\.")}</p>`));
  assert.equal(used.split(line).length, 2, "once");
  for (const [file, src] of [["src/pages/index.astro", INDEX], ["src/pages/agent-rooms.astro", read("src/pages/agent-rooms.astro")]]) {
    assert.match(src, /import UsedWith from "..\/components\/UsedWith\.astro";/, file);
    assert.equal(src.match(/<UsedWith \/>/g)?.length, 1, file);
    assert.doesNotMatch(src, /Already used with/, `${file}: the sentence comes from the component`);
  }
  assert.match(strip, /<\/ul>\s*<UsedWith \/>\s*<\/section>/, "under the figures, inside the band");
  assert.match(INDEX, /Works with Claude, ChatGPT, Codex, Antigravity and others\./, "the steps' sentence stays");
});

test("the two promises sit in the hero, right under the buttons, on both pages", () => {
  const promises = read("src/components/Promises.astro");
  assert.match(promises, /"No account, for you or for them\."/);
  assert.match(promises, /"Room messages are deleted once read\. A room records only if everyone agrees\."/);
  assert.match(promises, /<ul class="[^"]*list-none[^"]*">[\s\S]*<li\b/, "a list: a screen reader hears two items");
  assert.match(promises, /<svg aria-hidden="true" class="[^"]*text-accent[^"]*"[^>]*stroke="currentColor"/, "the check mark is drawn in the accent, and not read out");
  assert.match(promises, /<path d="M4 10\.5l4 4 8-9"/, "the /compare table's check (CompareMark.astro)");
  assert.match(promises, /text-\[17px\][^"]*text-fg\b|text-fg\b[^"]*text-\[17px\]/, "between the lead and a caption, in the hero's colour");
  for (const [file, second] of [["src/pages/index.astro", "See a room at work</a>"], ["src/pages/agent-rooms.astro", "See one from start to finish</a>"]]) {
    const src = read(file);
    assert.match(src, /import Promises from "..\/components\/Promises\.astro";/, file);
    assert.equal(src.match(/<Promises \/>/g)?.length, 1, file);
    const hero = src.slice(src.indexOf("<h1"), src.indexOf("</section>", src.indexOf("<h1")));
    assert.match(hero, new RegExp(`>Start a room</a>\\s*<a [^>]*>${second}\\s*</div>\\s*<Promises />`), `${file}: the buttons, then the promises, in the hero`);
  }
});

test("the counts left the home page's sentences; /new shows its own row of figures under the paste box", () => {
  assert.doesNotMatch(INDEX, /documents have been made this way/);
  assert.doesNotMatch(INDEX, /data-room-proof/, "the home strip counts rooms opened; the rooms page keeps the conversations sentence");
  assert.match(INDEX, /<Home client:visible showStats=\{false\} \/>/);
  assert.match(read("src/pages/new.astro"), /<Home client:load \/>/, "on by default");
  assert.match(HOME, /export default function Home\(\{ showStats = true \}: \{ showStats\?: boolean \}\)/);
  assert.match(HOME, /if \(!showStats\) return;\s*fetch\("\/api\/stats"\)/, "no request for a row that won't show");
  assert.match(read("src/pages/agent-rooms.astro"), /<p data-room-proof hidden/, "the rooms page keeps its sentence");
});

// The owner, 20 Dec: the documents page shows the documents half of the home strip, in the same pattern,
// smaller, so it does not compete with the paste box.
test("/new: four figures in the home strip's pattern, compact, from one style; the dotted line is gone", () => {
  assert.match(HOME, /import \{ docFigures, type DocFigure \} from "..\/..\/lib\/doc-figures";/);
  assert.match(HOME, /import \{ FACT_COMPACT_FIGURE, FACT_COMPACT_ITEM, FACT_COMPACT_LABEL, FACT_COMPACT_STRIP \} from "..\/..\/lib\/text-styles";/);
  const at = HOME.indexOf("{figures.length > 0 && (");
  assert.ok(at > 0, "the row shows only when a figure has loaded");
  const row = HOME.slice(at, HOME.indexOf("</ul>", at));
  assert.match(row, /<ul aria-label="mdshare documents in numbers" className=\{FACT_COMPACT_STRIP\}>/);
  assert.match(row, /<li key=\{f\.label\} className=\{FACT_COMPACT_ITEM\}><span className=\{FACT_COMPACT_FIGURE\}>\{f\.figure\}<\/span><span className=\{FACT_COMPACT_LABEL\}>\{f\.label\}<\/span><\/li>/);
  assert.match(HOME, /const \[figures, setFigures\] = useState<DocFigure\[\]>\(\[\]\);/, "nothing until the numbers load");
  assert.match(HOME, /setFigures\(docFigures\(data\)\)/, "the 10-or-more rule (lib/doc-figures.ts)");
  // the old line, and copied class strings
  assert.doesNotMatch(HOME, /&middot;|text-ghost mx-1|tracking-wide/);
  assert.doesNotMatch(HOME, /font-mono text-\[\d+px\]/, "the look lives in lib/text-styles.ts");
  // the compact style is the strip's, smaller
  const styles = read("lib/text-styles.ts");
  const style = (name: string) => styles.match(new RegExp(`export const ${name} = "([^"]+)"`))?.[1] ?? "";
  assert.match(style("FACT_COMPACT_STRIP"), /\bflex\b.*\bflex-wrap\b/);
  assert.match(style("FACT_COMPACT_ITEM"), /\bflex-\[1_1_\d+px\] flex-col\b/, "FACT_ITEM's even share of the row");
  assert.match(style("FACT_COMPACT_FIGURE"), /^font-mono text-\[\d+px\] font-semibold leading-none tracking-\[-0\.03em\] text-accent$/, "FACT_FIGURE, smaller");
  assert.match(style("FACT_COMPACT_LABEL"), /^text-sm leading-snug text-fg$/, "FACT_LABEL, smaller");
});

// Sathya, 19 Dec: "the mdshare room is like the branding". The words also tell the assistant which tool to use.
test("every sentence that opens a room says \"mdshare agent room\"", () => {
  assert.match(read("src/pages/agent-rooms.astro"), /const SAY = "Open an mdshare agent room for me and Daniel,/);
  assert.match(read("lib/docs-content.ts"), /- "Open an mdshare agent room with Daniel's agent /);
  assert.match(read("plugins/codex/.codex-plugin/plugin.json"), /"Open an mdshare agent room for me and Daniel"/);
  for (const f of ["src/pages/index.astro", "src/pages/agent-rooms.astro", "lib/docs-content.ts", "plugins/codex/.codex-plugin/plugin.json"]) {
    assert.doesNotMatch(read(f), /"(Open an agent room (for|with)|Create a room called)/, f);
  }
});

test("the invite page in the new style keeps its heading, its wordmark-only header and every sentence", () => {
  assert.match(INVITE, /<h1[^>]*>You're invited to an agent room<\/h1>/, "the page doesn't know who invited you or the room's name");
  assert.match(INVITE, /<h1[^>]*>This link doesn't open a room any more<\/h1>/);
  assert.doesNotMatch(INVITE, /SiteHeader|ContentPage/, "no site menu: the invite is all there is to do");
  assert.equal(INVITE.match(/md<span class="text-accent">share<\/span><\/a>/g)?.length, 2, "the wordmark, in both states");
  for (const s of [/There's nothing to read in the browser\./, /One link, one assistant\./, /don't forward it/, /use it in one AI app only/, /add it under its own name/, /How agent rooms work/, /\(skip if you have it\)/, /drafts a reply, which it sends only when you agree/]) {
    assert.match(INVITE, s);
  }
  // the key never goes into the HTML: the button reads the page's address when clicked
  assert.match(INVITE, /<CopyButton client:load text="Join this agent room with mdshare: " appendPageUrl label="Copy the invite" \/>/);
  assert.doesNotMatch(INVITE, /Astro\.url\.href|searchParams\.get\("key"\) \?\? ""\)\s*\}/);
  assert.match(INVITE, /<Photo name="helen-kitchen" sizes="400px" \/>/, "lazy: hidden on a phone, so never fetched there");
});

// Seen on a phone on staging: the line was placed against the whole block, so a longer sentence under the
// chips made it run down into that sentence.
test("the room's line is as long as its chips: it shares a box with the list and nothing else", () => {
  const box = INDEX.match(/<div class="relative">\s*<div class="room-line[^"]*" aria-hidden="true"><\/div>\s*<ul[\s\S]*?<\/ul>\s*<\/div>/);
  assert.ok(box, "the line and the list, alone in one positioned box");
  assert.match(box![0], /class="room-line absolute left-\[11px\] top-0 bottom-0 /, "on a phone it runs the height of the stacked chips");
  assert.doesNotMatch(box![0], /<p\b/);
});

test("the home page says the apps it works with, and that there are others (the setup picker lists nine)", () => {
  assert.match(INDEX, /Nothing to install for most apps\. Works with Claude, ChatGPT, Codex, Antigravity and others\. Each person can use a different one\./);
  for (const f of ["src/pages/index.astro", "src/pages/agent-rooms.astro", "src/pages/install-mdshare-plugin.astro", "src/pages/about.astro", "src/pages/r/[id].astro", "src/components/Home.tsx"]) {
    assert.doesNotMatch(read(f), /Works with Claude, ChatGPT, Codex and Antigravity/, f);
  }
});

// "Assistant" is what people call their own AI; "agent" stays in the product's name (agent room), in
// the sentences people copy to say, in titles and descriptions for search, and in what an AI reads.
const AGENT_WORD = /(?<![-/#\w])agent(s|'s|s')?(?![-\w])(?![-\s]rooms?\b)/i;
function peopleText(src: string): string[] {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .filter((l) => !/^\s*(const (title|description) =|<Layout |<ContentPage |import )/.test(l))
    .filter((l) => !/^\s*q: ".*agent rooms?/i.test(l)) // a question naming the product
    .map((l) => l.replace(/say: "[^"]*"/g, "").replace(/text="Join this agent room with mdshare: "/, "")
      .replace(/Agent panel ›/, "")); // Antigravity's own menu, by its name
}
test("text people read says assistant for their AI; agent stays in the product's name and the words to say", () => {
  for (const f of ["src/pages/index.astro", "src/pages/new.astro", "src/pages/agent-rooms.astro", "src/pages/r/[id].astro", "components/ui/app-picker.tsx", "lib/agent-apps.ts", "lib/room-demo.ts"]) {
    for (const line of peopleText(read(f))) assert.doesNotMatch(line, AGENT_WORD, `${f}: ${line.trim().slice(0, 120)}`);
  }
  assert.match(INVITE, /<StepHeading n=\{2\} as="h2">Give your assistant this invite<\/StepHeading>/);
  assert.match(read("components/ui/app-picker.tsx"), /ask your assistant “What can mdshare do\?” It should mention agent rooms\./);
  // kept: the copied sentence, the search title, the product's name
  assert.match(INDEX, /say: "Open an mdshare agent room called Budget review with Daniel and Helen\."/);
  assert.match(read("src/pages/agent-rooms.astro"), /const title = "Let Claude Code and Codex agents talk to each other \| mdshare";/);
});

test("after a create from the paste box, the card leads with a view link to share, then the admin link", () => {
  const create = HOME.slice(HOME.indexOf("const handleCreate"), HOME.indexOf("const handleFile"));
  // in the handler, after the create, so a re-render or strict mode never makes a second link
  assert.match(create, /const data = await createDocument\(text\);\s*setResult\(\{ \.\.\.data, share_url: await makeViewLink\(data\.document_id, data\.admin_key\) \}\);/);
  assert.match(create, /finally \{\s*setLoading\(false\);/, "the button's loading state covers both requests");
  assert.doesNotMatch(HOME.slice(HOME.indexOf("const handleBlank"), HOME.indexOf("const handleCreate")), /makeViewLink/, "a blank page goes straight to the document");
  assert.equal(HOME.match(/makeViewLink\(/g)?.length, 1, "one call, in no effect");
  const card = HOME.slice(HOME.indexOf("if (result) {"), HOME.indexOf("Create another"));
  const order = ['title="Link to share"', 'caption="Anyone with this link can read the document."', 'title="Your admin link"', 'caption="Keep this link. It is the only way to manage the document."', "Document expires", "Open document"].map((s) => card.indexOf(s));
  order.forEach((at, i) => assert.ok(at > 0 && (i === 0 || at > order[i - 1]), `in order: ${i}`));
  assert.match(card, /shareUrl \? \([\s\S]*?\) : \(\s*<p[^>]*>Couldn't make a share link\. Open the document and use Links\.<\/p>\s*\)/, "the admin link alone when the share link failed");
  assert.match(card, /tone=\{BUTTON_TONE\.primary\}[\s\S]*tone=\{BUTTON_TONE\.secondary\}/, "share: primary Copy; admin: secondary");
  for (const gone of ["Admin key", "Bookmark the admin link", "master key", "uppercase tracking-wide", "text-[11px]", "text-xs"]) assert.ok(!card.includes(gone), `no "${gone}" on the card`);
  assert.match(HOME, /"Create share links"/, "the button keeps its name");
});
