import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1, addDoc } from "./test-sqlite-d1.ts";
import { lastEdit } from "./last-edit.ts";

test("last edit: of two saves in the same second, the later one is shown", async () => {
  const { db, d: sqlite } = sqliteD1();
  addDoc(sqlite, "d1");
  const ins = sqlite.prepare("INSERT INTO versions (id, document_id, content, content_hash, edited_by, created_at) VALUES (?, 'd1', 'c', 'h', ?, '2026-12-14 03:00:00')");
  ins.run("zzz", "Asha"); // ids are random: the earlier save may sort after the later one
  ins.run("aaa", "Ravi");
  assert.equal((await lastEdit(db as never, "d1"))?.edited_by, "Ravi");
  assert.equal(await lastEdit(db as never, "nope"), null);
});
