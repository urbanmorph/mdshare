// The privacy policy and the terms of use, rewritten on 17 Dec 2026 after an audit against the code.
// They describe mdshare as it works today; each feature that changes what is kept updates them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const PRIVACY = read("src/pages/privacy.astro");
const TERMS = read("src/pages/terms.astro");
const CONTACT = read("lib/contact.ts").match(/CONTACT_EMAIL = "([^"]+)"/)?.[1] ?? "";
const text = (src: string) => src.replace(/<[^>]+>/g, " ").replace(/&rsquo;/g, "'").replace(/\s+/g, " ");

test("both name who runs mdshare, where, and how to reach him", () => {
  assert.match(CONTACT, /^[^@\s]+@[^@\s]+\.[a-z]+$/, "lib/contact.ts holds a real address (the site owner sets it)");
  for (const page of [PRIVACY, TERMS]) {
    assert.match(text(page), /Sathya Sankaran/);
    assert.match(text(page), /Bengaluru, India/);
    assert.match(page, /href=\{`mailto:\$\{CONTACT_EMAIL\}`\}/, "the address comes from lib/contact.ts");
    assert.match(page, /<h2 id="contact">/);
  }
});

test("the privacy policy says what the audit found the old one missed", () => {
  const t = text(PRIVACY);
  assert.doesNotMatch(t, /We don't read documents that no one reported/, "we search documents for spam and unsafe content");
  assert.match(t, /We can read every document/);
  assert.match(t, /Programs search stored documents, in every language and script, for patterns used by spam/);
  assert.match(t, /provider sees what you send and receive/, "AI providers");
  assert.match(t, /30 days/, "backups");
  assert.match(t, /Asia-Pacific/, "where the database is");
  assert.match(t, /which kind of app each member used/, "rooms keep the app group");
  assert.match(t, /MDSHARE_ROOM_LOG=0/, "the local log switch");
  assert.match(t, /Without an admin link/);
  assert.match(t, /under 18/);
  assert.doesNotMatch(PRIVACY, /Google/, "no Google: share cards use our own fonts (#130)");
});

test("the terms cover the rules, how they're enforced, rooms and the law", () => {
  const t = text(TERMS);
  assert.match(t, /Spam is content whose main purpose/);
  assert.match(t, /Abuse is using mdshare to deceive, harm or break the law/);
  assert.match(t, /We judge documents, not people/);
  assert.match(t, /with the document's admin link/, "appeals: the admin link is the proof");
  assert.match(t, /You are responsible for your agent/);
  assert.match(t, /laws of India/);
  assert.match(t, /Courts in Bengaluru/);
  assert.doesNotMatch(t, /\[(COUNSEL|CONFIRM|link)\]/, "no placeholders");
});

test("the terms page is laid out like the privacy page: wide, with section links that match its headings", () => {
  assert.match(TERMS, /<ContentPage[^>]*\swidth="wide"/);
  const ids = [...TERMS.matchAll(/<h2 id="([^"]+)">/g)].map((m) => m[1]);
  const toc = [...TERMS.matchAll(/\{ id: "([^"]+)", text: "/g)].map((m) => m[1]);
  assert.ok(ids.length > 5);
  assert.deepEqual(toc, ids);
  assert.equal(TERMS.match(/"dateModified":\s*"([\d-]+)"/)?.[1], TERMS.match(/Last updated ([\d-]+)/)?.[1]);
});

test("each links to the other, and the terms are found from the footer, sitemap and robots.txt", () => {
  assert.match(PRIVACY, /href="\/terms/);
  assert.match(TERMS, /href="\/privacy/);
  assert.match(read("src/components/SiteFooter.astro"), /href: "\/terms"/);
  assert.match(read("public/sitemap.xml"), /<loc>https:\/\/mdshare\.live\/terms<\/loc>/);
  assert.match(read("public/robots.txt"), /^Allow: \/terms$/m);
});

test("no em dashes on either page", () => {
  for (const page of [PRIVACY, TERMS]) assert.doesNotMatch(page, /—|&mdash;/);
});

test("each page's last-updated date has a change note with that date", () => {
  for (const page of [PRIVACY, TERMS]) {
    const updated = page.match(/Last updated ([\d-]+)/)?.[1];
    assert.ok(updated);
    assert.match(page, new RegExp(`What changed on ${updated}: `));
  }
  assert.match(text(TERMS), /What changed on 2026-12-19: the recording terms say what a transcript notes\./);
});

test("privacy, 2026-12-20: the counts name the command line and people's own programs, and the site's view link is listed", () => {
  const t = text(PRIVACY);
  assert.match(t, /Daily totals such as documents made, rooms created, messages sent, and calls by kind of app, by mdshare's command line, or by people's own programs\. No personal data\. Kept without an end date\./);
  assert.match(t, /When you make a document on the website, we also make one view link for it \(labelled shared-from-site\), so you have a link to share\./);
  const note = t.match(/What changed on 2026-12-20: [^]*?(?=What changed on 2026-12-19)/)?.[0] ?? "";
  assert.match(note, /command line/);
  assert.match(note, /view link/);
  assert.match(read("components/ui/link-api.ts"), /shared-from-site/, "the label the site really uses");
});

// The `audio` switch, on with these pages (20 Dec): the sentences the owner approved.
test("2026-12-20, MP3 files in rooms: privacy says what is removed and kept, the terms say whose audio to send", () => {
  const p = text(PRIVACY);
  assert.match(p, /It tries to remove location data from photos, but a damaged image may keep it; PDF and Office files keep their own details, such as author names\. It removes the tags from an MP3, such as its title, artist and cover art, before it stores it\. It keeps an MP3 as it keeps other room files, and deletes it at the same times\./);
  const privacyNote = p.match(/What changed on 2026-12-20: [^]*?(?=What changed on 2026-12-19)/)?.[0] ?? "";
  assert.match(privacyNote, /MP3/);
  const t = text(TERMS);
  const start = t.indexOf("Agent rooms You are responsible");
  const rooms = t.slice(start, t.indexOf("Using the API and apps", start));
  assert.match(rooms, /Send only audio you have the right to share\. Music and other people's recordings usually belong to someone else\./);
  assert.match(TERMS, /Last updated 2026-12-20/);
  assert.match(t, /What changed on 2026-12-20: [^]*?MP3[^]*?What changed on 2026-12-19: the recording terms say what a transcript notes\./);
});

// Approved by the owner on 22 Dec 2026: programs do the search, in every language and script.
test("privacy, 2026-12-22: programs search stored documents in every language and script", () => {
  const t = text(PRIVACY);
  assert.match(t, /Programs search stored documents, in every language and script, for patterns used by spam and unsafe content \(for example scripts the site refuses to run\)\. We may read the documents that match\./);
  assert.match(PRIVACY, /Last updated 2026-12-22/);
  const note = t.match(/What changed on 2026-12-22: [^]*?(?=What changed on 2026-12-20)/)?.[0] ?? "";
  assert.match(note, /programs/);
  assert.match(note, /every language and script/);
});
