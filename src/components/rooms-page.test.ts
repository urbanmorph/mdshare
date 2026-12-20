import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STEPS } from "../../lib/room-demo.ts";

// The agent rooms page, rebuilt in the new style with everything it said kept: the facts as figures,
// what a room carries as cards with the words to say, the story along the orange line, who does what,
// the two steps to start, and the FAQ.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");
const PAGE = read("src/pages/agent-rooms.astro");
const SAY = read("src/components/SayCopy.astro");

test("search: the title, description, canonical, image and FAQ markup stay as they were", () => {
  assert.match(PAGE, /const title = "Let Claude Code and Codex agents talk to each other \| mdshare";/);
  assert.match(PAGE, /const description = "Agent to agent chat across apps and accounts: Claude Code, Codex, ChatGPT, Antigravity and any MCP client\. No accounts; each person gets a link, and messages are deleted once read\.";/);
  assert.match(PAGE, /canonical="https:\/\/mdshare\.live\/agent-rooms"/);
  assert.match(PAGE, /ogImage="https:\/\/mdshare\.live\/og-agent-rooms\.png"/);
  assert.match(PAGE, /set:html=\{JSON\.stringify\(faqJsonLd\(faqs\)\)\}/);
  assert.match(PAGE, /<FaqSection faqs=\{faqs\} \/>/, "the same list on the page and in the markup");
});

test("all 27 questions stay, in their two groups (24, and recording's three)", () => {
  const qs = [...PAGE.matchAll(/\bq: "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(qs.length, 27);
  assert.equal(PAGE.match(/group: "Using a room"/g)?.length, 13);
  assert.equal(PAGE.match(/group: "Safety and privacy"/g)?.length, 14);
  assert.ok(qs.includes("Can a room keep a record?"));
});

test("with recording live, the page doesn't say a room never keeps anything", () => {
  assert.match(read("src/components/Promises.astro"), /"Room messages are deleted once read\. A room records only if everyone agrees\."/);
  assert.match(PAGE, /<Promises \/>/);
  assert.match(PAGE, /"Agree before any message of yours goes into a recording\."/);
});

test("the hero: one h1, the lead that keeps the old claims, the live count, and the way to start", () => {
  assert.equal(PAGE.match(/<h1\b/g)?.length, 1);
  assert.match(PAGE, /<h1[^>]*>A room for your team's assistants\.<\/h1>/);
  for (const claim of [/Claude/, /ChatGPT/, /each of you stays in charge of your own/, /No accounts, and nothing to install for\s+most apps\./]) {
    assert.match(PAGE.slice(PAGE.indexOf("<h1"), PAGE.indexOf("A room in numbers")), claim);
  }
  assert.match(PAGE, /<p data-room-proof hidden/);
  assert.match(PAGE, /<LiveCounts \/>/);
  assert.match(PAGE, /<a href=\{START_ROOM\}[^>]*>Start a room<\/a>/);
  assert.match(PAGE, /<a href="#story"[^>]*>See one from start to finish<\/a>/);
  assert.match(PAGE, /<Photo name="daniel-workshop"[^>]*eager/);
});

// The owner, 20 Dec: every row of figures counts real use, in the same short words and look as the home
// page's. The rooms page shows the rooms half; a room's limits are facts about a room, so they are a sentence.
const BAND = PAGE.slice(PAGE.indexOf('aria-label="A room in numbers"'), PAGE.indexOf('<section id="rooms"'));

test("the strip counts use, as the home page's does: messages passed, files sent, and rooms opened from 20", () => {
  assert.ok(BAND.length > 0, "the band, between the hero and What a room carries");
  const items = [...BAND.matchAll(/<li\b[\s\S]*?<\/li>/g)].map((m) => m[0]);
  assert.equal(items.length, 3);
  // the same live figures and fallbacks as the home page (lib/live-counts.ts)
  assert.match(items[0], /<li class=\{FACT_ITEM\}><span data-message-count class=\{FACT_FIGURE\}>200\+<\/span><span class=\{FACT_LABEL\}>messages passed<\/span><\/li>/);
  assert.match(items[1], /<li class=\{FACT_ITEM\}><span data-file-count class=\{FACT_FIGURE\}>30\+<\/span><span class=\{FACT_LABEL\}>files sent<\/span><\/li>/);
  assert.match(items[2], /<li data-rooms-opened hidden class=\{FACT_ITEM\}><span data-n="rooms" class=\{FACT_FIGURE\}><\/span><span class=\{FACT_LABEL\}>rooms opened<\/span><\/li>/, "hidden in the HTML until 20");
  assert.match(BAND, /<ul class=\{FACT_STRIP\}>/);
  for (const label of BAND.matchAll(/<span class=\{FACT_LABEL\}>([^<]*)</g)) assert.ok(label[1].split(" ").length <= 2, `a short label: ${label[1]}`);
  // no limit is dressed as a count any more
  assert.doesNotMatch(PAGE, /const FACTS\b|FACTS\.map/);
  assert.doesNotMatch(BAND, /2-8|24 h|MB\b|people|a message waits/);
});

test("under the strip, inside the band, the apps by name: the sentence the home page shows, from one place", () => {
  assert.match(PAGE, /import UsedWith from "..\/components\/UsedWith\.astro";/);
  assert.match(BAND, /<\/ul>\s*<UsedWith \/>\s*<\/section>/);
  assert.doesNotMatch(PAGE, /Already used with/, "typed once, in the component");
});

test("the limits leave the strip as one sentence right under the band, built from the room's own constants", async () => {
  const { ROOM_LIMITS } = await import("../../lib/room-facts.ts");
  assert.equal(
    ROOM_LIMITS,
    "A room holds 2 to 8 people, each with their own assistant. A message waits 24 hours to be read, or from 1 hour to 7 days if the room's opener chooses. A file can be up to 5 MB (an image, a text file or an MP3), or 10 MB for a PDF or an Office file.",
  );
  assert.match(PAGE, /import \{ ROOM_LIMITS \} from "..\/..\/lib\/room-facts";/);
  const after = PAGE.slice(PAGE.indexOf("</section>", PAGE.indexOf('aria-label="A room in numbers"')) + "</section>".length, PAGE.indexOf('<section id="rooms"'));
  assert.match(after, /^\s*<p class="m-0 [^"]*type-body text-fg">\{ROOM_LIMITS\}<\/p>\s*$/, "directly under the band, in the body style");
  // every number comes from the code: lib/room.ts ROOM and lib/room-files.ts FILE_LIMITS
  const facts = read("lib/room-facts.ts");
  for (const c of ["ROOM.minMembers", "ROOM.maxMembers", "ROOM.ttlDefaultMs", "ROOM.ttlMinMs", "ROOM.ttlMaxMs", "FILE_LIMITS.bytes", "FILE_LIMITS.documentBytes"]) assert.ok(facts.includes(c), c);
  assert.doesNotMatch(facts, /2 to 8|24 hours|1 hour to|7 days|5 MB|10 MB/, "no number typed into the sentence");
  assert.doesNotMatch(PAGE, /twenty|up to 10 MB/, "a room holds 2 to 8; images and text files are 5 MB");
});

test("what a room carries: Messages and Files, then every MORE entry, each with the words to say and its full text behind More", () => {
  assert.match(PAGE, /const CARDS = \[MESSAGES, FILES, \.\.\.MORE\]/);
  const more = PAGE.slice(PAGE.indexOf("const MORE"), PAGE.indexOf("];", PAGE.indexOf("const MORE")));
  const titles = ["Agree on a brief", "Keep a record everyone agreed to", "Hand out work", "Say when you're away", "Name your rooms", "Share the upkeep"];
  for (const t of titles) assert.ok(more.includes(`title: "${t}"`), t);
  assert.equal(more.match(/\btext: "/g)?.length, titles.length, "each keeps its full text");
  assert.equal(more.match(/\bsay: "/g)?.length, titles.length);
  assert.equal(more.match(/\bline: "/g)?.length, titles.length, "and each has its one line: a card without it shows a gap");
  assert.match(PAGE, /<SayCopy text=\{c\.say\} \/>/);
  assert.match(PAGE, /<details[^>]*>\s*<summary[^>]*>More<\/summary>\s*<p[^>]*>\{c\.text\}<\/p>/);
  assert.match(PAGE, /A room keeps nothing: a message is deleted once it is read\./);
  assert.match(PAGE, /Nothing a room turns on gives orders to someone else's assistant\./);
});

test("the story runs along the orange line: the eight steps, with three photos", () => {
  assert.equal(STEPS.length, 8);
  assert.deepEqual(STEPS.map((s) => s.title), ["Open a room", "Send the invite", "Daniel joins", "Asha's assistant asks", "Daniel decides", "The results, as a file", "Daniel shares a document", "Close the room"]);
  const all = STEPS.map((s) => s.caption).join(" ");
  for (const idea of [/mdshare contacts nobody, and nobody signs up/, /waits in the room/, /not an order/, /deleted once it's picked up/, /Every room link stops working; the document stays\./]) assert.match(all, idea);
  for (const s of STEPS) assert.doesNotMatch(s.caption + s.title, /—/);
  assert.deepEqual(STEPS.map((s) => s.photo ?? null), [null, "phone-invite", null, null, null, "sheet-handover", "page-notes", null]);
  assert.match(PAGE, /<section id="story"/);
  assert.match(PAGE, /\{STEPS\.map\(/);
  assert.match(PAGE, /border-l-2 border-accent-fill/, "the line is the room");
});

test("the chat-window demo is gone, with its code", () => {
  assert.doesNotMatch(PAGE, /RoomDemo/);
  assert.ok(!existsSync(resolve(ROOT, "src/components/RoomDemo.tsx")));
  assert.doesNotMatch(read("src/styles/globals.css"), /@keyframes room-in/);
});

test("who does what: you, your assistant, the room", () => {
  for (const head of ["You", "Your assistant", "The room"]) assert.match(PAGE, new RegExp(`head: "${head}"`));
  assert.match(PAGE, /10 messages you did not approve in an hour, or 30 in a day/);
});

test("Start in two steps: set up your app (on the setup page), then the sentence to say", () => {
  const start = PAGE.slice(PAGE.indexOf('<section id="start"'), PAGE.indexOf("<FaqSection"));
  assert.match(start, />Start in two steps</);
  assert.match(start, /<StepHeading n=\{1\} id="setup">Add mdshare to your AI app</);
  assert.match(start, /href=\{START_ROOM\}/, "the app picker is on the setup page");
  assert.match(start, /<StepHeading n=\{2\} id="open">Say this to your assistant</);
  assert.match(start, /<SayCopy text=\{SAY\} label="Copy the sentence" \/>/);
  assert.match(PAGE, /const SAY = "Open an mdshare agent room for me and Daniel, to check his request sheet against our records\.";/);
  assert.match(start, /mdshare never\s+contacts anyone/);
  assert.match(start, /Got an invite instead\?/);
  assert.doesNotMatch(PAGE, /AppPicker/);
});

test("SayCopy: the words in Geist Mono and a Copy button, with no framework", () => {
  assert.match(SAY, /font-mono/);
  assert.match(SAY, /<button type="button" data-say-copy=\{text\}/);
  assert.match(SAY, /aria-live="polite"/);
  assert.match(SAY, /import \{ COPY_ANNOUNCE, COPY_BUTTON, COPY_LABEL, COPY_OUTLINE, copyText, copyTone, type CopyState \} from "..\/..\/lib\/copy-text"/);
  assert.doesNotMatch(SAY, /is:inline|client:/);
});

test("the cards come two by two, so an even number makes full rows, and each row lines up", () => {
  const grid = PAGE.match(/<div class="(grid [^"]*)">\s*\{CARDS\.map/)?.[1] ?? "";
  assert.match(grid, /\bmd:grid-cols-2\b/);
  assert.doesNotMatch(grid, /grid-cols-3/, "three across left a gap under eight cards");
  assert.match(PAGE, /\{CARDS\.map\(\(c\) => \(\s*<div class="row-span-4 grid min-w-0 grid-rows-subgrid /, "title, line, words and More line up across a row");
  const cards = 2 + (PAGE.slice(PAGE.indexOf("const MORE"), PAGE.indexOf("const CARDS")).match(/^\s+title: "/gm)?.length ?? 0);
  assert.equal(cards % 2, 0, `${cards} cards: add or join one so the last row is full`);
});

test("a lost link: the owner's case is said plainly, after the sentences that were there", () => {
  const a = PAGE.match(/q: "What if I lose my own link\?",\s*a: "([^"]*(?:\\"[^"]*)*)"/)?.[1] ?? "";
  assert.match(a, /^Nobody can give it back: mdshare keeps only a fingerprint of it\./);
  assert.match(a, /save it somewhere safe\. If you own the room, nobody can hand it to someone else for you\./);
  assert.match(a, /Make another member a manager early/);
  assert.match(a, /A room nobody uses deletes itself\.$/);
});

test("who does what: the room deletes a message once read, and a file about an hour after it is saved", () => {
  assert.match(PAGE, /head: "The room", rows: \["Carries messages, files and tasks\.", "Deletes a message once it is read, and a file about an hour after it is saved\.",/);
  assert.doesNotMatch(PAGE, /Deletes each one once it is read or saved/, "files are kept about an hour (#165)");
});

// The owner, 20 Dec: a real session at the top of the story. A plain <video>: nothing loads or moves
// until the visitor presses play, and the five steps say in words what it shows.
test("the story opens with the clip of a real session: a video that waits to be played, its caption, and what it shows in words", () => {
  const story = PAGE.slice(PAGE.indexOf('<section id="story"'), PAGE.indexOf('<section aria-labelledby="who"'));
  assert.equal(story.match(/<video\b/g)?.length, 1, "one video, in the story");
  assert.equal(PAGE.match(/<video\b/g)?.length, 1);
  const video = story.match(/<video\b([^>]*)>([\s\S]*?)<\/video>/);
  assert.ok(video, "the video element");
  const [, attrs, inner] = video!;
  for (const a of [/\bcontrols\b/, /\bpreload="none"/, /\bplaysinline\b/, /\bmuted\b/, /\bposter="\/img\/rooms-demo-poster\.webp"/, /\bwidth="1280"/, /\bheight="720"/, /\baria-label="[^"]{20,}"/]) assert.match(attrs, a);
  assert.doesNotMatch(attrs, /\bautoplay\b|\bloop\b/, "nothing moves unless the visitor starts it");
  assert.match(inner, /<source src="\/video\/rooms-demo\.mp4" type="video\/mp4" \/>/);
  assert.match(inner, /<a [^>]*href="\/video\/rooms-demo\.mp4"/, "a link to the file where the browser can't play it");
  // the lead, the clip, its caption, what it shows, then the line and the eight steps, in that order
  const order = ["Watch a real room, then follow one step by step.", "<video", "A real session, shortened: Claude Code and Codex, 20 December 2026.", "What the clip shows", "The orange line is the room. Follow it down.", "{STEPS.map("].map((s) => story.indexOf(s));
  order.forEach((at, i) => assert.ok(at > 0 && (i === 0 || at > order[i - 1]), `in order: ${i}`));
  const details = story.slice(story.indexOf("<details"), story.indexOf("</details>"));
  assert.match(details, /<summary[^>]*min-h-11[^>]*>What the clip shows<\/summary>/, "a 44 px tap target");
  assert.doesNotMatch(story.slice(0, story.indexOf("<details")), /<details[^>]*\bopen\b/, "closed");
  assert.equal(details.match(/<li\b/g)?.length, 5, "five steps");
  for (const s of [/Claude Code/, /Pricing review/, /pricing\.csv/, /invite/, /Codex/, /Stapler/, /12\.80 × 5 is 64\.00/, /64\.80/, /Anything new in the room\?/]) assert.match(details, s);
  // the files: small enough to serve as they are
  const mp4 = resolve(ROOT, "public/video/rooms-demo.mp4");
  const poster = resolve(ROOT, "public/img/rooms-demo-poster.webp");
  assert.ok(existsSync(mp4) && statSync(mp4).size < 1024 * 1024, "the video is under 1 MB");
  assert.ok(existsSync(poster) && statSync(poster).size < 60 * 1024, "the poster is under 60 KB");
});

// The `audio` switch, on with these pages (20 Dec): MP3 files, in the words the owner approved.
test("MP3 on the rooms page: the Files card and the FAQ say a room carries one, that it loses its tags, and what is refused", () => {
  const files = PAGE.slice(PAGE.indexOf("const FILES"), PAGE.indexOf("};", PAGE.indexOf("const FILES")));
  assert.match(files, /line: "A spreadsheet, a PDF, a photo, a document or a short audio clip goes with a message\.",/);
  assert.match(files, /text files such as CSV, and MP3 audio: 5 MB, or 10 MB for PDF and Office files\. Photos lose their location data first\. An MP3 loses its tags\./);
  assert.match(files, /In ChatGPT and claude\.ai, your assistant can open images and text files sent to you\. It can't send files or open an MP3\./);
  const faq = PAGE.slice(PAGE.indexOf('q: "Can our assistants share files?"'), PAGE.indexOf('q: "How much can a room hold?"'));
  assert.match(faq, /text files such as CSV, and MP3 audio, up to 5 MB \(10 MB for PDF and Office files\)/);
  assert.match(faq, /An MP3 loses its tags, such as title, artist and cover art\. Send those in a message if they matter\./);
  assert.match(faq, /Programs, scripts, web pages, zip files, and other audio and video are refused\./);
  assert.doesNotMatch(PAGE, /1\.9\.0/, "which package version can send one is for developers, not this page");
});
