// Piece 2 (spec §1, B5): the room's brief as the database sees it. briefLink decides whether a link may
// be a brief (by the permission the database holds, not the link's prefix); briefState reads its state
// in one query, with no content.
import { test } from "node:test";
import assert from "node:assert/strict";
import { briefLink, briefState } from "./room-doc.ts";
import { sqliteD1, addDoc, addLink } from "./test-sqlite-d1.ts";

const NOW = Date.UTC(2026, 11, 18, 9);
const DAY = 86400_000;
const CMT = "cmt_" + "c".repeat(32);
const VIW = "viw_" + "v".repeat(32);
const EDT = "edt_" + "e".repeat(32);
const url = (doc: string, key: string) => `https://mdshare.live/d/${doc}?key=${key}`;
const iso = (ms: number) => new Date(ms).toISOString();

function world() {
  const { d, db, roundTrips } = sqliteD1();
  addDoc(d, "brief01", "Brief", iso(NOW + 30 * DAY));
  return { d, db, roundTrips };
}

test("a comment or view link to a live document can be the brief", async () => {
  const { d, db } = world();
  await addLink(d, "brief01", CMT, "comment");
  await addLink(d, "brief01", VIW, "view");
  assert.deepEqual(await briefLink(db, url("brief01", CMT)), { url: url("brief01", CMT), doc_id: "brief01", link_id: `link-${CMT}` });
  assert.deepEqual(await briefLink(db, url("brief01", VIW)), { url: url("brief01", VIW), doc_id: "brief01", link_id: `link-${VIW}` });
});

test("an edit link is refused, and so is a comment link the database says can now edit", async () => {
  const { d, db } = world();
  await addLink(d, "brief01", EDT, "edit");
  await addLink(d, "brief01", CMT, "edit"); // its prefix says comment; its permission was raised
  const refusal = { error: "Every member would be able to rewrite the brief. Use a comment or view link." };
  assert.deepEqual(await briefLink(db, url("brief01", EDT)), refusal);
  assert.deepEqual(await briefLink(db, url("brief01", CMT)), refusal);
});

test("an admin link, a revoked or unknown link, an expired document and one under review are refused", async () => {
  const { d, db } = world();
  assert.match((await briefLink(db, "https://mdshare.live/d/brief01?key=adm_" + "a".repeat(32)) as { error: string }).error, /admin link/);
  await addLink(d, "brief01", CMT, "comment", { active: 0 });
  assert.ok("error" in await briefLink(db, url("brief01", CMT)), "revoked");
  assert.ok("error" in await briefLink(db, url("brief01", VIW)), "no such link");
  addDoc(d, "old0001", "Old", iso(NOW - DAY));
  await addLink(d, "old0001", VIW, "view", { id: "l-old" });
  assert.ok("error" in await briefLink(db, url("old0001", VIW)), "expired");
  addDoc(d, "hidden1");
  d.prepare("UPDATE documents SET hidden_at = ? WHERE id = ?").run(iso(NOW), "hidden1");
  await addLink(d, "hidden1", "cmt_" + "d".repeat(32), "comment");
  assert.match((await briefLink(db, url("hidden1", "cmt_" + "d".repeat(32))) as { error: string }).error, /under review/);
});

test("briefState: one query; the hash, the size in bytes, and the sooner of the two expiries", async () => {
  const { d, db, roundTrips } = world();
  await addLink(d, "brief01", CMT, "comment", { expiresAt: iso(NOW + 10 * DAY) });
  const before = roundTrips();
  const s = await briefState(db, "brief01", `link-${CMT}`, NOW);
  assert.equal(roundTrips() - before, 1);
  assert.deepEqual(s, { state: "ok", hash: "hash-brief01", bytes: Buffer.byteLength("# Brief"), expires_at: iso(NOW + 10 * DAY) });
  await addLink(d, "brief01", VIW, "view");
  assert.equal((await briefState(db, "brief01", `link-${VIW}`, NOW)).expires_at, iso(NOW + 30 * DAY), "the document's, when the link has none");
});

test("briefState: gone, and why", async () => {
  const { d, db } = world();
  await addLink(d, "brief01", CMT, "comment");
  const link = `link-${CMT}`;
  const why = async () => {
    const s = await briefState(db, "brief01", link, NOW);
    assert.equal(s.state, "gone");
    return s.why;
  };
  d.prepare("UPDATE links SET permission = 'edit' WHERE id = ?").run(link);
  assert.equal(await why(), "its link can now edit it");
  d.prepare("UPDATE links SET permission = 'comment', is_active = 0 WHERE id = ?").run(link);
  assert.equal(await why(), "its link was revoked");
  d.prepare("UPDATE links SET is_active = 1, expires_at = ? WHERE id = ?").run(iso(NOW - 1), link);
  assert.equal(await why(), "it expired");
  d.prepare("UPDATE links SET expires_at = NULL WHERE id = ?").run(link);
  d.prepare("UPDATE documents SET hidden_at = ? WHERE id = 'brief01'").run(iso(NOW));
  assert.equal(await why(), "it is under review");
  d.prepare("UPDATE documents SET hidden_at = NULL, expires_at = ? WHERE id = 'brief01'").run(iso(NOW - 1));
  assert.equal(await why(), "it expired");
  d.prepare("DELETE FROM links WHERE id = ?").run(link);
  assert.equal(await why(), "it was deleted");
  assert.equal((await briefState(db, "nosuchdoc", link, NOW)).hash, null, "nothing to compare once it is gone");
});

test("briefState: over 20 KB, counted in bytes, is too large", async () => {
  const { d, db } = world();
  await addLink(d, "brief01", CMT, "comment");
  const set = (content: string) => d.prepare("UPDATE documents SET content = ? WHERE id = 'brief01'").run(content);
  set("é".repeat(10240)); // 20480 bytes: the limit itself is fine
  assert.equal((await briefState(db, "brief01", `link-${CMT}`, NOW)).state, "ok");
  set("é".repeat(10241)); // 10241 characters, 20482 bytes
  assert.deepEqual(await briefState(db, "brief01", `link-${CMT}`, NOW), { state: "too_large", why: "it is over 20 KB", hash: "hash-brief01", bytes: 20482, expires_at: iso(NOW + 30 * DAY) });
});
