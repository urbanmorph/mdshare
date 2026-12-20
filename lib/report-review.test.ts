import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewSql } from "./report-review.ts";
import { fileReport } from "./report.ts";
import { sqliteD1, addDoc } from "./test-sqlite-d1.ts";

// The review commands (scripts/reports.mjs), run on SQLite with the production migrations.

async function setup() {
  const t = sqliteD1();
  addDoc(t.d, "spam123456");
  addDoc(t.d, "fine123456");
  for (const r of ["a", "b", "c"]) {
    await fileReport(t.db, { documentId: "spam123456", reporter: r, reason: "phishing", note: r === "a" ? "fake login" : null, verified: true });
  }
  await fileReport(t.db, { documentId: "fine123456", reporter: "z", reason: "other", note: null, verified: false });
  return t;
}
const run = (d: ReturnType<typeof sqliteD1>["d"], sql: string) => d.prepare(sql).all();

test("list: each reported document, hidden first, with its reasons and counts", async () => {
  const { d } = await setup();
  const rows = run(d, reviewSql("list")) as { id: string; reports: number; verified: number; reasons: string; hidden_at: string | null }[];
  assert.deepEqual(rows.map((r) => r.id), ["spam123456", "fine123456"]);
  assert.equal(rows[0].reports, 3);
  assert.equal(rows[0].verified, 3);
  assert.equal(rows[0].reasons, "phishing");
  assert.ok(rows[0].hidden_at);
  assert.equal(rows[1].hidden_at, null);
});

test("show: the document and its reports' notes", async () => {
  const { d } = await setup();
  const [doc, notes] = reviewSql("show", "spam123456").split(";\n").map((q) => run(d, q));
  assert.equal((doc[0] as { content: string }).content, "# Doc spam123456");
  assert.equal((notes as { note: string | null }[]).filter((n) => n.note).length, 1);
});

test("delete: the document and its reports go", async () => {
  const { d } = await setup();
  d.exec(reviewSql("delete", "spam123456"));
  assert.equal(run(d, "SELECT id FROM documents WHERE id = 'spam123456'").length, 0);
  assert.equal(run(d, "SELECT id FROM reports WHERE document_id = 'spam123456'").length, 0);
});

test("restore: shown again, its reports cleared, so hiding needs three new ones", async () => {
  const { d } = await setup();
  d.exec(reviewSql("restore", "spam123456"));
  assert.equal((run(d, "SELECT hidden_at FROM documents WHERE id = 'spam123456'")[0] as { hidden_at: null }).hidden_at, null);
  assert.equal(run(d, "SELECT id FROM reports WHERE document_id = 'spam123456'").length, 0);
});

test("a document id must look like one: nothing else reaches the SQL", () => {
  for (const bad of ["", "x", "a'; DROP TABLE documents; --", "abc def123", undefined]) {
    assert.throws(() => reviewSql("show", bad as string));
  }
  assert.throws(() => reviewSql("nuke" as "list"));
});

test("a document id is 6 to 32 of A-Z a-z 0-9 _ -", () => {
  const id = (n: number) => "aZ0_-".repeat(7).slice(0, n);
  for (const good of [id(6), id(32)]) assert.match(reviewSql("show", good), new RegExp(`WHERE id = '${good}'`));
  for (const bad of [id(5), id(33), "abc.def1", "abcdef\n"]) assert.throws(() => reviewSql("show", bad), /Not a document id/);
});

test("delete and restore first say whether the document exists", () => {
  for (const c of ["delete", "restore"] as const) {
    assert.match(reviewSql(c, "spam123456"), /^SELECT COUNT\(\*\) AS found FROM documents WHERE id = 'spam123456';\n/);
  }
});
