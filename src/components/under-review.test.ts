import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDocLink } from "../../lib/room-doc.ts";
import { sqliteD1, addDoc, addLink } from "../../lib/test-sqlite-d1.ts";

// A document hidden by readers' reports (lib/report.ts) is under review for every link but its
// admin link. API routes get that from lib/authorize.ts; these paths resolve the key themselves,
// so each must check underReview too. Source checks, like document-page.test.ts.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");

for (const file of ["src/pages/d/[id].astro", "src/pages/d/[id]/og.png.ts", "src/worker.ts"]) {
  test(`${file} refuses a document under review`, () => {
    assert.match(read(file), /underReview\(/);
  });
}

test("the document page tells the reader the document is under review, with status 403", () => {
  const page = read("src/pages/d/[id].astro");
  assert.match(page, /under review/i);
  assert.match(page, /Astro\.response\.status = 403/);
});

test("a room can't point to a document under review", async () => {
  const VIEW = "viw_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const { d, db } = sqliteD1();
  addDoc(d, "doc1abcdef");
  await addLink(d, "doc1abcdef", VIEW, "view");
  const link = `https://mdshare.live/d/doc1abcdef?key=${VIEW}`;
  assert.ok("url" in (await checkDocLink(db, link)));
  d.prepare("UPDATE documents SET hidden_at = ?").run(new Date().toISOString());
  assert.ok("error" in (await checkDocLink(db, link)));
});

test("a resolved document carries no Turnstile result: no page or route needs it", async () => {
  const { resolveDocument } = await import("../../lib/permissions.ts");
  const VIEW = "viw_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const { d, db } = sqliteD1();
  addDoc(d, "doc1abcdef");
  d.prepare("UPDATE documents SET bot_check = 'pass'").run();
  await addLink(d, "doc1abcdef", VIEW, "view");
  const r = await resolveDocument(db, VIEW, "doc1abcdef");
  assert.ok(r && !("bot_check" in r.doc));
});
