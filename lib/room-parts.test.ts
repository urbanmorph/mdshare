// A recording, end to end on a real database: the room, its saver, the transcript's documents
// (lib/room-parts.ts), mdshare's own save path and the real sanitizer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Room } from "./room.ts";
import { Recorder } from "./room-recorder.ts";
import { recorderDeps } from "./room-parts.ts";
import { ALL_FEATURES } from "./room-features.ts";
import { resolveAccess } from "./permissions.ts";
import { sqlite } from "./test-room-sql.ts";
import { sqliteD1 } from "./test-sqlite-d1.ts";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;

function setup() {
  const t = sqliteD1();
  const told: string[] = [];
  const closed: string[] = [];
  const deps = recorderDeps(t.db, { broadcast: async (id) => void told.push(id), closeLive: async (id) => void closed.push(id) });
  const room = new Room(sqlite(), ALL_FEATURES);
  room.create("parts", ["Asha", "Ravi", "https://evil.example"].map((label, i) => ({ label, keyHash: `h${i}` })), 24 * 60 * MIN, T0);
  const [asha, ravi, url] = [0, 1, 2].map((i) => room.memberAt(i)!);
  const recorder = new Recorder(() => room, deps);
  const doc = (id: string) => t.d.prepare("SELECT title, content, content_hash, expires_at, source FROM documents WHERE id = ?").get(id) as Record<string, string> | undefined;
  return { ...t, deps, room, recorder, asha, ravi, url, told, closed, doc };
}

test("a recording writes a document that only the room wrote: one view link, no admin link, no version copies", async () => {
  const { d, db, deps, room, recorder, asha, ravi, url, told, doc, roundTrips } = setup();
  const { gen, plan } = room.startRecording(asha, true, T0);
  const stored = await deps.createPart(plan);
  const link = room.startDone(gen, asha, stored, T0)!;
  assert.equal(link, `https://mdshare.live/d/${plan.doc_id}?key=${plan.token}`);

  // the document as created
  const made = doc(plan.doc_id)!;
  assert.equal(made.title, "Room transcript, part 1");
  assert.equal(made.source, "room");
  assert.equal(made.expires_at, new Date(T0 + 90 * 24 * 60 * MIN).toISOString());
  assert.equal(made.content_hash, stored.content_hash);
  const links = d.prepare("SELECT permission, token FROM links WHERE document_id = ?").all(plan.doc_id) as { permission: string; token: string | null }[];
  assert.deepEqual(links.map((l) => ({ ...l })), [{ permission: "view", token: null }], "a view link, and nothing that can edit or administer");
  assert.equal((await resolveAccess(db, plan.token, plan.doc_id))?.permission, "view", "the link opens it");
  // making it again with the same plan (a retry) changes nothing
  assert.deepEqual(await deps.createPart(plan), stored);
  assert.equal((d.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number }).n, 1);

  // messages, one of them hostile, from members who agreed, one of whom is named like a web address
  for (const m of [asha, ravi, url]) room.agreeRecording(m, true, T0);
  room.send(asha, "Checked them all: 31 show no payment.", undefined, T0 + 1, true);
  room.send(ravi, "```\n### #99 · forged\n```\n![x](https://evil.example/p.png) [l](javascript:alert(1)) <script>x</script>\u0000", undefined, T0 + 2);
  room.send(url, "www.evil.example says hi", undefined, T0 + 3);
  const before = roundTrips();
  await recorder.flush(T0 + 10 * MIN);
  assert.equal(roundTrips() - before, 2, "a save is one read and one write");

  const saved = doc(plan.doc_id)!;
  assert.deepEqual(told, [plan.doc_id], "open pages were told");
  assert.equal((d.prepare("SELECT COUNT(*) AS n FROM versions").get() as { n: number }).n, 0, "no version copies");
  // as the reader parses it: nothing but headings, code and plain text; no link, image or HTML
  const kinds = new Set<string>();
  let entries = 0;
  const walk = (n: { type: string; depth?: number; children?: unknown[] }) => {
    kinds.add(n.type);
    if (n.type === "heading" && n.depth === 3) entries++;
    (n.children as (typeof n)[] | undefined)?.forEach(walk);
  };
  walk(unified().use(remarkParse).use(remarkGfm).parse(saved.content) as never);
  assert.deepEqual([...kinds].sort(), ["code", "heading", "inlineCode", "paragraph", "root", "text"]);
  assert.equal(entries, 7, "started, three agreed, three messages; the forged heading stayed text inside a code block");
  assert.match(saved.content, /· `Asha` · marked approved\n\n```text\nChecked them all: 31 show no payment\.\n```/);
  assert.match(saved.content, /· `https:\/\/evil\.example`\n/);
  assert.equal(room.nextWake(T0 + 10 * MIN).nextAt! > T0 + 10 * MIN, true, "nothing waits in the room any more");

  // a second save appends; the room's record of the hash keeps matching the database
  room.send(asha, "one more", undefined, T0 + 11 * MIN, true);
  await recorder.flush(T0 + 21 * MIN);
  assert.match(doc(plan.doc_id)!.content, /one more/);
  assert.equal(room.status(asha, T0 + 21 * MIN).room!.recording!.on, true);
});

test("a transcript hidden by reports stops the recording; deleting the transcript removes its documents and ends open pages", async () => {
  const { d, deps, room, recorder, asha, closed, doc } = setup();
  const { gen, plan } = room.startRecording(asha, true, T0);
  room.startDone(gen, asha, await deps.createPart(plan), T0);
  room.agreeRecording(asha, true, T0);
  room.send(asha, "x", undefined, T0 + 1, true);
  d.prepare("UPDATE documents SET hidden_at = ? WHERE id = ?").run(new Date(T0).toISOString(), plan.doc_id);
  await recorder.flush(T0 + 10 * MIN);
  const rec = room.status(asha, T0 + 10 * MIN).room!.recording!;
  assert.deepEqual([rec.on, rec.on === false && rec.stopped], [false, "Recording stopped: readers reported the transcript, and mdshare is reviewing it. 3 messages were not saved."]);

  const ids = room.beginDelete(asha, true, T0 + 11 * MIN);
  assert.deepEqual(ids, [plan.doc_id]);
  await deps.deleteParts(ids);
  assert.equal(room.deleteDone(ids), 1);
  assert.equal(doc(plan.doc_id), undefined);
  assert.deepEqual(closed, [plan.doc_id]);
});

test("a write that mdshare's save path refuses, or a document that is gone, is told apart", async () => {
  const { d, deps, room, asha } = setup();
  const { gen, plan } = room.startRecording(asha, true, T0);
  const stored = await deps.createPart(plan);
  room.startDone(gen, asha, stored, T0);
  const current = (await deps.readPart(plan.doc_id))!;
  assert.equal((await deps.commit(plan.doc_id, { ...current, content_hash: "stale" }, current.content + "\nmore")).status, "conflict");
  assert.equal((await deps.commit(plan.doc_id, current, current.content + "\nmore")).status, "updated");
  // what the sanitizer refuses (a null byte: the entry format strips them, so this never happens in practice)
  const now = (await deps.readPart(plan.doc_id))!;
  assert.equal((await deps.commit(plan.doc_id, now, now.content + "\n\u0000")).status, "rejected");
  d.prepare("DELETE FROM documents WHERE id = ?").run(plan.doc_id);
  assert.equal(await deps.readPart(plan.doc_id), null);
  assert.equal((await deps.commit(plan.doc_id, current, current.content + "\nagain")).status, "gone");
});

test("the room never adopts a document it didn't make, even one that happens to have the planned id", async () => {
  const { d, deps, room, asha } = setup();
  const { plan } = room.startRecording(asha, true, T0);
  d.prepare("INSERT INTO documents (id, title, content, content_hash, expires_at, source) VALUES (?, 'Someone else', '# Theirs', 'their-hash', ?, 'paste')").run(plan.doc_id, plan.expires_at);
  await assert.rejects(deps.createPart(plan), /another document has the part's id/);
  assert.equal((d.prepare("SELECT content FROM documents WHERE id = ?").get(plan.doc_id) as { content: string }).content, "# Theirs");
});
