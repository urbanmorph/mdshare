import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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

test("one headline, on the page, written as markdown; the island's own screens use h2", () => {
  assert.equal((INDEX.match(/<h1\b/g) ?? []).length, 1);
  assert.match(INDEX, /<h1[\s\S]*>#<\/span>Share markdown with people\.[\s\S]*>#<\/span>Let their agents talk\.[\s\S]*<\/h1>/);
  assert.doesNotMatch(HOME, /<h1\b/, "the paste box sits under the page's headline");
  assert.match(HOME, /<h2[^>]*>Document created<\/h2>/);
  assert.doesNotMatch(HOME, /aria-label="mdshare pages"/);
  assert.doesNotMatch(HOME, /href="\/privacy"/);
  assert.match(INDEX, /href="\/agent-rooms"/, "the page links agent rooms");
});

test("the home page leads with the example and sends people to /new: no paste box of its own", () => {
  const h1 = INDEX.indexOf("</h1>"), story = INDEX.indexOf("<RoomDemo");
  assert.ok(h1 > 0 && story > h1, "headline, then the example");
  assert.doesNotMatch(INDEX, /<Home\b/);
  assert.match(INDEX, /<LinkButton href="\/new">Paste or drop a file<\/LinkButton>/);
});

test("the example plays under the headline: the same story as the agent rooms page", () => {
  assert.match(INDEX, /<RoomDemo client:visible \/>/);
  assert.ok(INDEX.indexOf("</h1>") < INDEX.indexOf("<RoomDemo"));
  assert.ok(!existsSync(resolve(ROOT, "src/components/HomeStory.astro")), "one story, not two copies");
});

test("what each side gets: a switch for people and their agents", () => {
  assert.match(INDEX, /<WhatYouGet client:visible \/>/);
  const sw = read("src/components/WhatYouGet.tsx");
  assert.match(sw, /aria-pressed=\{side === "people"\}/);
  assert.match(sw, /aria-pressed=\{side === "agents"\}/);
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
  assert.equal(HOME.match(/\.\.\.\(await createCheck\(\)\)/g)?.length, 2, "blank and paste");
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
  assert.equal(header.match(/href="\/new"[^>]*>New document</g)?.length, 2, "wide header and phone menu");
  assert.match(INDEX, /<LinkButton href="\/new">Paste or drop a file<\/LinkButton>/);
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

test("the sections under the example come into view as you scroll: CSS only, never for reduced motion", () => {
  const css = read("src/styles/globals.css");
  const rule = css.slice(css.indexOf("@supports (animation-timeline: view())"));
  assert.ok(rule.length > 0, "only where the browser has scroll-driven animation; elsewhere they simply show");
  assert.match(rule, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.reveal\s*\{/);
  assert.match(rule, /animation-timeline: view\(\);/);
  // under the example on the home page; on the agent rooms page, setup, "When a room needs more" and the FAQ
  assert.equal(INDEX.match(/class="reveal /g)?.length, 3);
  assert.match(read("src/components/WhatYouGet.tsx"), /className="reveal /);
  assert.equal(read("src/pages/agent-rooms.astro").match(/class="reveal /g)?.length, 3);
  assert.doesNotMatch(INDEX, /<script\b/, "no script for it");
});

test("the new pages reuse the site's parts: no copied styles", () => {
  const demo = read("src/components/RoomDemo.tsx"), what = read("src/components/WhatYouGet.tsx"), fresh = read("src/pages/new.astro");
  // one section heading style and one text-link style, shared
  for (const src of [INDEX, what]) assert.match(src, /SECTION_TITLE/);
  for (const src of [INDEX, fresh]) assert.match(src, /TEXT_LINK/);
  for (const src of [INDEX, what, fresh, demo]) {
    assert.doesNotMatch(src, /text-4xl font-semibold tracking-tight/, "the heading style lives in lib/text-styles.ts");
    assert.doesNotMatch(src, /text-accent hover:text-accent-hover underline/, "the link style lives in lib/text-styles.ts");
  }
  // numbered steps, permission labels and button colours come from their components
  assert.equal(INDEX.match(/<StepHeading n=\{\d\}/g)?.length, 3);
  assert.match(demo, /<PermissionBadge permission="comment"/);
  for (const src of [demo, what]) {
    assert.match(src, /BUTTON_TONE\./);
    assert.doesNotMatch(src, /bg-accent-fill px-|"bg-accent-fill font-semibold/, "button colours come from BUTTON_TONE");
  }
});
