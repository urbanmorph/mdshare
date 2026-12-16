import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReport, reporterId, fileReport, HIDE_AT, NOTE_MAX } from "./report.ts";
import { sqliteD1, addDoc } from "./test-sqlite-d1.ts";

// A reader reports a document. Each person counts once per document; after HIDE_AT different
// reporters who passed the Turnstile check, the document is hidden until mdshare reviews it.

const hiddenAt = (d: ReturnType<typeof sqliteD1>["d"], id = "doc1") =>
  (d.prepare("SELECT hidden_at FROM documents WHERE id = ?").get(id) as { hidden_at: string | null }).hidden_at;
const reports = (d: ReturnType<typeof sqliteD1>["d"]) =>
  (d.prepare("SELECT COUNT(*) AS n FROM reports").get() as { n: number }).n;

test("parseReport: a known reason and an optional note, trimmed", () => {
  assert.deepEqual(parseReport({ reason: "spam" }), { reason: "spam", note: null });
  assert.deepEqual(parseReport({ reason: "phishing", note: "  fake bank login  " }), { reason: "phishing", note: "fake bank login" });
  assert.deepEqual(parseReport({ reason: "other", note: "   " }), { reason: "other", note: null });
});

test("parseReport: an unknown reason, or a note too long, is an error", () => {
  assert.ok("error" in parseReport({ reason: "boring" }));
  assert.ok("error" in parseReport({}));
  assert.ok("error" in parseReport(null));
  assert.ok("error" in parseReport({ reason: "spam", note: 5 }));
  assert.ok("error" in parseReport({ reason: "spam", note: "x".repeat(NOTE_MAX + 1) }));
  assert.ok(!("error" in parseReport({ reason: "spam", note: "x".repeat(NOTE_MAX) })));
});

test("reporterId: the same person and document match; another document or person doesn't", async () => {
  const a = await reporterId("doc1", "1.2.3.4", "salt");
  assert.equal(a, await reporterId("doc1", "1.2.3.4", "salt"));
  assert.notEqual(a, await reporterId("doc2", "1.2.3.4", "salt"));
  assert.notEqual(a, await reporterId("doc1", "1.2.3.5", "salt"));
  assert.ok(!a.includes("1.2.3.4"));
});

test(`${HIDE_AT} verified reporters hide the document; fewer don't`, async () => {
  const { d, db } = sqliteD1();
  addDoc(d, "doc1");
  for (let i = 1; i < HIDE_AT; i++) {
    const r = await fileReport(db, { documentId: "doc1", reporter: `r${i}`, reason: "spam", note: null, verified: true });
    assert.equal(r.hidden, false);
  }
  assert.equal(hiddenAt(d), null);
  const r = await fileReport(db, { documentId: "doc1", reporter: `r${HIDE_AT}`, reason: "phishing", note: null, verified: true });
  assert.equal(r.hidden, true);
  assert.ok(hiddenAt(d));
});

test("the same reporter twice counts once", async () => {
  const { d, db } = sqliteD1();
  addDoc(d, "doc1");
  for (let i = 0; i < HIDE_AT + 2; i++) {
    await fileReport(db, { documentId: "doc1", reporter: "same", reason: "spam", note: null, verified: true });
  }
  assert.equal(reports(d), 1);
  assert.equal(hiddenAt(d), null);
});

test("reports that failed the Turnstile check are kept but never hide", async () => {
  const { d, db } = sqliteD1();
  addDoc(d, "doc1");
  for (let i = 0; i < HIDE_AT + 2; i++) {
    await fileReport(db, { documentId: "doc1", reporter: `bot${i}`, reason: "spam", note: null, verified: false });
  }
  assert.equal(reports(d), HIDE_AT + 2);
  assert.equal(hiddenAt(d), null);
});

test("a hidden document keeps its first hidden_at", async () => {
  const { d, db } = sqliteD1();
  addDoc(d, "doc1");
  for (let i = 0; i < HIDE_AT; i++) {
    await fileReport(db, { documentId: "doc1", reporter: `r${i}`, reason: "spam", note: null, verified: true });
  }
  const first = hiddenAt(d);
  await fileReport(db, { documentId: "doc1", reporter: "late", reason: "spam", note: null, verified: true });
  assert.equal(hiddenAt(d), first);
});

test("reports go with their document", async () => {
  const { d, db } = sqliteD1();
  addDoc(d, "doc1");
  await fileReport(db, { documentId: "doc1", reporter: "r", reason: "spam", note: null, verified: true });
  d.prepare("DELETE FROM documents WHERE id = 'doc1'").run();
  assert.equal(reports(d), 0);
});

test("one round trip", async () => {
  const t = sqliteD1();
  addDoc(t.d, "doc1");
  await fileReport(t.db, { documentId: "doc1", reporter: "r", reason: "spam", note: null, verified: true });
  assert.equal(t.roundTrips(), 1);
});

// The route's handler (src/pages/api/d/[id]/report.ts), end to end on SQLite.
import { reportRequest, REPORTS_PER_DAY } from "./report.ts";
import { addLink } from "./test-sqlite-d1.ts";

const VIEW = "viw_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ADMIN = "adm_dddddddddddddddddddddddddddddddd";
const pass = (async () => new Response(JSON.stringify({ success: true }))) as unknown as typeof fetch;
const post = (key: string, body: unknown, ip: string, token = "tok") =>
  new Request(`https://mdshare.test/api/d/doc1/report?key=${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, "X-Turnstile-Token": token },
    body: JSON.stringify(body),
  });

async function routeSetup() {
  const t = sqliteD1();
  addDoc(t.d, "doc1");
  await addLink(t.d, "doc1", VIEW, "view");
  await addLink(t.d, "doc1", ADMIN, "admin");
  return t;
}
const opts = { secret: "sec", salt: "salt", fetcher: pass };

test("route: three readers on different IPs hide the document; the answer never says so", async () => {
  const { d, db } = await routeSetup();
  for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
    const res = await reportRequest(db, post(VIEW, { reason: "spam" }, ip), "doc1", opts);
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { reported: true });
  }
  assert.ok(hiddenAt(d));
  // hidden now: the view link can't report again, or read it
  assert.equal((await reportRequest(db, post(VIEW, { reason: "spam" }, "4.4.4.4"), "doc1", opts)).status, 403);
});

test("route: the admin link can't report its own document", async () => {
  const { db } = await routeSetup();
  assert.equal((await reportRequest(db, post(ADMIN, { reason: "spam" }, "1.1.1.1"), "doc1", opts)).status, 400);
});

test("route: an unknown reason is 400; a wrong key is 404", async () => {
  const { db } = await routeSetup();
  assert.equal((await reportRequest(db, post(VIEW, { reason: "meh" }, "1.1.1.1"), "doc1", opts)).status, 400);
  assert.equal((await reportRequest(db, post("viw_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", { reason: "spam" }, "1.1.1.1"), "doc1", opts)).status, 404);
});

test("route: without a Turnstile pass, reports are kept but don't hide", async () => {
  const { d, db } = await routeSetup();
  const fail = (async () => new Response(JSON.stringify({ success: false }))) as unknown as typeof fetch;
  for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
    assert.equal((await reportRequest(db, post(VIEW, { reason: "spam" }, ip), "doc1", { ...opts, fetcher: fail })).status, 201);
  }
  for (const ip of ["4.4.4.4", "5.5.5.5", "6.6.6.6"]) {
    assert.equal((await reportRequest(db, post(VIEW, { reason: "spam" }, ip, ""), "doc1", opts)).status, 201);
  }
  assert.equal(reports(d), 6);
  assert.equal(hiddenAt(d), null);
});

test(`route: ${REPORTS_PER_DAY} reports a day per IP, then 429`, async () => {
  const { d, db } = await routeSetup();
  for (let i = 0; i < REPORTS_PER_DAY; i++) {
    addDoc(d, `x${i}`);
    await addLink(d, `x${i}`, `viw_${String(i).padStart(32, "b")}`, "view");
    const req = new Request(`https://mdshare.test/api/d/x${i}/report?key=viw_${String(i).padStart(32, "b")}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.9" },
      body: JSON.stringify({ reason: "spam" }),
    });
    assert.equal((await reportRequest(db, req, `x${i}`, opts)).status, 201);
  }
  assert.equal((await reportRequest(db, post(VIEW, { reason: "spam" }, "9.9.9.9"), "doc1", opts)).status, 429);
});
