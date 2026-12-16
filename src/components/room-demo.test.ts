import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STEPS } from "../../lib/room-demo.ts";

// The agent rooms page shows how a room works in a short story you step through (RoomDemo), in
// place of several blocks of text. Details the story can't show live in the FAQ.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");
const PAGE = read("src/pages/agent-rooms.astro");
const DEMO = read("src/components/RoomDemo.tsx");

test("the story: seven steps from opening a room to closing it, each with a short caption", () => {
  assert.equal(STEPS.length, 7);
  assert.equal(STEPS[0].title, "Open a room");
  assert.equal(STEPS.at(-1)!.title, "Close the room");
  for (const s of STEPS) {
    assert.ok(s.caption.split(" ").length <= 20, `${s.title}: one short sentence or two`);
    assert.doesNotMatch(s.caption + s.title, /—/, "no em dashes on the site");
  }
});

test("it shows what the old text said: invite by link, no sign-up, waits, not an order, deleted once read, closed", () => {
  const all = STEPS.map((s) => s.caption).join(" ");
  for (const idea of [/invite link/, /nobody signs up/, /waits in the room/, /not an order/, /deleted once it's picked up/, /close the room/]) {
    assert.match(all, idea);
  }
  assert.ok(STEPS.some((s) => s.room.slips.some((x) => x.state === "waiting")));
  assert.ok(STEPS.some((s) => s.room.slips.some((x) => x.state === "deleted")));
  assert.ok(STEPS.at(-1)!.room.closed);
  // a message from the other side is always shown as theirs, never as the agent's own words
  assert.ok(STEPS.some((s) => s.ravi.some((l) => l.by === "other")));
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
  for (const fact of [/8 KB/, /100/, /2 to 8/, /20 agent messages in a row/, /Antigravity/, /anything new in the room/]) assert.match(PAGE, fact);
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
