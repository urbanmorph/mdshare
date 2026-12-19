import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STEPS } from "../../lib/room-demo.ts";

// The agent rooms page and the home page show how a room works in a short story you step through
// (RoomDemo). Details the story can't show live in the agent rooms FAQ.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");
const PAGE = read("src/pages/agent-rooms.astro");
const DEMO = read("src/components/RoomDemo.tsx");

test("the story: eight steps from opening a room to closing it, each with a short caption", () => {
  assert.equal(STEPS.length, 8);
  assert.equal(STEPS[0].title, "Open a room");
  assert.equal(STEPS.at(-1)!.title, "Close the room");
  for (const s of STEPS) {
    assert.ok(s.caption.split(" ").length <= 20, `${s.title}: one short sentence or two`);
    assert.doesNotMatch(s.caption + s.title, /—/, "no em dashes on the site");
  }
});

test("it shows how a room works: invite by link, no sign-up, waits, not an order, deleted once read, closed", () => {
  const all = STEPS.map((s) => s.caption).join(" ");
  for (const idea of [/invite link/, /nobody signs up/, /waits in the room/, /not an order/, /deleted once it's picked up/, /closes the room/]) {
    assert.match(all, idea);
  }
  assert.ok(STEPS.some((s) => s.room.slips.some((x) => x.state === "waiting")));
  assert.ok(STEPS.some((s) => s.room.slips.some((x) => x.state === "deleted")));
  assert.ok(STEPS.at(-1)!.room.closed);
  // a message from the other side is always shown as theirs, never as the agent's own words
  assert.ok(STEPS.some((s) => s.ravi.some((l) => l.by === "other")));
  assert.ok(STEPS.some((s) => s.asha.some((l) => l.by === "other")));
  // each time an agent uses mdshare, its chat says so, as the apps do
  assert.ok(STEPS.every((s, i) => i === 1 || s.asha.some((l) => l.by === "tool")));
});

test("the example is a real exchange: a filtered sheet, a check, and a document Daniel comments on", () => {
  const text = JSON.stringify(STEPS);
  for (const fact of [/18 rows/, /31 show no payment/, /13 names/]) assert.match(text, fact);
  const first = STEPS.findIndex((s) => s.doc);
  assert.ok(first > 0 && first < STEPS.length - 1, "the document appears while the room is open");
  assert.ok(STEPS.slice(first).every((s) => s.doc), "and stays, even once the room is closed");
  const commented = STEPS.findIndex((s) => s.doc?.comment);
  assert.ok(commented >= first, "Daniel comments on it");
});

test("files go through the room: Asha's agent sends the list with send_message, Daniel's agent saves it", () => {
  const ashaTools = STEPS.flatMap((s) => s.asha).filter((l) => l.by === "tool").map((l) => l.text);
  const raviTools = STEPS.flatMap((s) => s.ravi).filter((l) => l.by === "tool").map((l) => l.text);
  assert.ok(ashaTools.some((t) => /send_message, with \S+\.csv/.test(t)), "the file goes with a message");
  assert.ok(!ashaTools.some((t) => /upload_markdown/.test(t)), "not as a document Asha's agent uploads");
  assert.ok(raviTools.some((t) => /save_attachment/.test(t)), "Daniel's agent saves it");
  const sent = STEPS.findIndex((s) => s.room.slips.some((x) => x.file && x.state === "waiting"));
  assert.ok(sent > 0 && STEPS[sent + 1].room.slips.some((x) => x.file && x.state === "deleted"), "the file waits, then is deleted once saved");
  assert.ok(STEPS.some((s) => s.ravi.some((l) => l.by === "other" && l.file)), "Daniel's chat shows the file with the message");
  assert.match(DEMO, /slip\.file/);
});

test("the demo draws each app with the site's colour tokens, and no other company's logo", () => {
  for (const part of ["Asha's chat in Claude", "Daniel's chat in ChatGPT", "The agent room", "The shared document, on mdshare"]) {
    assert.ok(DEMO.includes(part) || DEMO.includes("${who}'s chat in ${app}"), part);
  }
  assert.match(DEMO, /<Chat who="Asha" app="Claude"/);
  assert.match(DEMO, /<Chat who="Daniel" app="ChatGPT"/);
  assert.doesNotMatch(DEMO, /<img\b/);
  assert.doesNotMatch(DEMO, /#[0-9A-Fa-f]{6}\b/);
});

test("the page: the story under the headline, then setup and the FAQ; the long text blocks are gone", () => {
  assert.match(PAGE, /<RoomDemo client:visible \/>/);
  assert.ok(PAGE.indexOf("<RoomDemo") < PAGE.indexOf('id="start"'), "the story comes before setup");
  for (const gone of ['id="how"', 'id="keeps"', 'id="why"', 'id="in-charge"']) assert.ok(!PAGE.includes(gone), gone);
});

test("what the story can't show is in the FAQ: limits, expiry, hearing about messages, who's in charge", () => {
  for (const q of [/How much can a room hold\?/, /How do I hear about new messages\?/, /Who is in charge of a room\?/, /Why not just copy and paste\?/]) {
    assert.match(PAGE, q);
  }
  for (const fact of [/8 KB/, /100/, /2 to 8/, /10 messages in an hour, and 30 in a day/, /Antigravity/, /anything new in the room/]) assert.match(PAGE, fact);
});

test("the demo plays by itself while on screen, pauses on hover or focus, stops once someone picks a step, never for reduced motion", () => {
  assert.match(DEMO, /new IntersectionObserver/);
  assert.match(DEMO, /prefers-reduced-motion: reduce\)"\)\.matches/);
  assert.match(DEMO, /onPointerEnter=\{\(\) => setHeld\(true\)\}/);
  assert.match(DEMO, /if \(!playing \|\| held\) return;/);
  assert.match(DEMO, /stopped\.current = true;/);
  // the caption isn't read out every few seconds while it plays
  assert.match(DEMO, /aria-live=\{playing \? "off" : "polite"\}/);
});

test("the demo: keyboard and screen readers can follow, motion respects reduced motion", () => {
  assert.match(DEMO, /aria-label=\{`Step \$\{i \+ 1\}: \$\{s\.title\}`\}/);
  assert.match(DEMO, /aria-current=\{i === at \? "step" : undefined\}/);
  assert.match(DEMO, /ArrowRight/);
  assert.match(DEMO, /motion-safe:/);
});

test("the controls are small icons, each named for screen readers", () => {
  for (const name of ["Previous step", "Next step", "Start again"]) assert.match(DEMO, new RegExp(`aria-label="${name}"`), name);
  assert.match(DEMO, /aria-label=\{playing \? "Pause" : "Play"\}/);
  assert.match(DEMO, /aria-pressed=\{playing\}/);
  // no words on the buttons
  assert.doesNotMatch(DEMO, />\s*(Back|Next|Start again)\s*</);
  assert.doesNotMatch(DEMO, /\{playing \? "Pause" : "Play"\}\s*</);
});

test("the demo passes Lighthouse accessibility: big enough step targets, readable placeholder text, no text caught mid-fade", () => {
  // Lighthouse on the live home page (17 Dec 2026) scored accessibility 91: 10 px step dots, faint composer text,
  // and a line measured while it faded in
  assert.match(DEMO, /className="grid size-6 place-items-center/, "each step dot has a 24 px target");
  assert.doesNotMatch(DEMO, /text-xs text-faint/, "the pretend composers use readable text");
  const css = readFileSync(resolve(ROOT, "src/styles/globals.css"), "utf8");
  const enter = css.slice(css.indexOf("@keyframes room-in"), css.indexOf("}", css.indexOf("@keyframes room-in") + 40) + 1);
  assert.doesNotMatch(enter, /opacity/, "the entrance slides; it never shows text at low contrast");
});
