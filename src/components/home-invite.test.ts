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
  assert.match(INDEX, /<Home client:load \/>/);
  assert.doesNotMatch(HOME, /<main\b/);
});

test("one headline, and no row of page links (the header and footer have them)", () => {
  assert.equal(HOME.match(/<h1\b/g)?.length, 2, "one for each screen: the form, and the links after creating");
  assert.match(HOME, /<h1[^>]*>Share markdown\. Get a link\.<\/h1>/);
  assert.doesNotMatch(HOME, /aria-label="mdshare pages"/);
  assert.doesNotMatch(HOME, /href="\/privacy"/);
  assert.match(HOME, /href="\/agent-rooms"/, "the sentence under the headline links agent rooms");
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
