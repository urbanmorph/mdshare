// The live numbers on the static pages (src/components/LiveCounts.astro fills them with fillCounts).
// The text in the page is the fallback: it stays until a count arrives that is at least what it says.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://mdshare.live/" });
after(() => GlobalRegistrator.unregister());
const { fallbackFloor, fillCounts, liveFigure, wantsCounts } = await import("./live-counts.ts");

/** The home page's strip, the rooms page's strip and its sentence, as the pages mark them. */
const page = () => {
  document.body.innerHTML = `
    <span data-doc-count>4K+</span>
    <span data-comment-count>500+</span>
    <span data-message-count>200+</span>
    <span data-file-count>30+</span>
    <li data-rooms-opened hidden><span data-n="rooms"></span> rooms opened</li>
    <p data-room-proof hidden><strong data-n="conversations"></strong> conversations, <strong data-n="replies"></strong> replies</p>`;
  return {
    text: (sel: string) => document.querySelector(sel)!.textContent,
    hidden: (sel: string) => (document.querySelector(sel) as HTMLElement).hidden,
  };
};

const STATS = {
  documents_created: 4248,
  comments_posted: 581,
  rooms: { created: 3, messages: { sent: 228 }, files: { sent: 36, saved: 18 }, conversations: 3, replies: 143 },
};

test("a fallback says the number it stands for: 4K+ is 4000, 200+ is 200", () => {
  assert.equal(fallbackFloor("4K+"), 4000);
  assert.equal(fallbackFloor("1.2K+"), 1200);
  assert.equal(fallbackFloor("500+"), 500);
  assert.equal(fallbackFloor(" 200+ "), 200);
  assert.equal(fallbackFloor("2M+"), 2_000_000);
  assert.equal(fallbackFloor(""), 0);
});

test("a live count replaces the fallback only when it is at least the fallback's number, and at least 10", () => {
  assert.equal(liveFigure(228, "200+"), "228");
  assert.equal(liveFigure(200, "200+"), "200");
  assert.equal(liveFigure(199, "200+"), null, "never something smaller-looking than the fallback");
  assert.equal(liveFigure(4248, "4K+"), "4.2K");
  assert.equal(liveFigure(3999, "4K+"), null);
  assert.equal(liveFigure(9, ""), null, "under 10 the number says nothing yet");
  for (const bad of [undefined, null, "300", Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(liveFigure(bad, "200+"), null, String(bad));
});

test("the live answer fills the four counts (files sent too); the rooms figure and the rooms sentence stay hidden under 20", () => {
  const p = page();
  fillCounts(document, STATS);
  assert.equal(p.text("[data-doc-count]"), "4.2K");
  assert.equal(p.text("[data-comment-count]"), "581");
  assert.equal(p.text("[data-message-count]"), "228");
  assert.equal(p.text("[data-file-count]"), "36");
  assert.ok(p.hidden("[data-rooms-opened]"));
  assert.ok(p.hidden("[data-room-proof]"));
});

test("at 20 rooms the rooms-opened figure shows; the rooms page's sentence waits for 20 conversations", () => {
  const p = page();
  fillCounts(document, { ...STATS, rooms: { ...STATS.rooms, created: 20 } });
  assert.equal(p.hidden("[data-rooms-opened]"), false);
  assert.equal(p.text("[data-rooms-opened] [data-n]"), "20");
  assert.ok(p.hidden("[data-room-proof]"));
  fillCounts(document, { ...STATS, rooms: { ...STATS.rooms, conversations: 20, replies: 1234 } });
  assert.equal(p.hidden("[data-room-proof]"), false);
  assert.equal(p.text('[data-room-proof] [data-n="replies"]'), "1.2K");
});

test("the API failed or answered something else: every fallback stays, nothing hidden shows", () => {
  for (const answer of [null, undefined, {}, { rooms: null }, { documents_created: "lots", rooms: { messages: null, files: null } }, { rooms: { files: { sent: "36" } } }]) {
    const p = page();
    fillCounts(document, answer);
    assert.equal(p.text("[data-doc-count]"), "4K+");
    assert.equal(p.text("[data-comment-count]"), "500+");
    assert.equal(p.text("[data-message-count]"), "200+");
    assert.equal(p.text("[data-file-count]"), "30+");
    assert.ok(p.hidden("[data-rooms-opened]"));
    assert.ok(p.hidden("[data-room-proof]"));
  }
});

test("a count below its fallback leaves the fallback in place", () => {
  const p = page();
  fillCounts(document, { documents_created: 3000, comments_posted: 499, rooms: { created: 3, messages: { sent: 150 }, files: { sent: 29 } } });
  assert.equal(p.text("[data-doc-count]"), "4K+");
  assert.equal(p.text("[data-comment-count]"), "500+");
  assert.equal(p.text("[data-message-count]"), "200+");
  assert.equal(p.text("[data-file-count]"), "30+");
});

test("a page with nothing to fill makes no request", () => {
  document.body.innerHTML = "<p>No figures here.</p>";
  assert.equal(wantsCounts(document), false);
  page();
  assert.equal(wantsCounts(document), true);
  document.body.innerHTML = "<span data-file-count>30+</span>";
  assert.equal(wantsCounts(document), true, "the files figure alone is enough");
});
