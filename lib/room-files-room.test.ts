import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, RoomError, ROOM } from "./room.ts";
import { sqlite } from "./test-room-sql.ts";

// Files in a room (lib/room.ts): a file waits for each member it was sent to until they save it,
// and is deleted an hour after all have (lib/room-file-grace.test.ts), or when its message lifetime
// ends, or when they leave, or when the room closes. An upload never sent is deleted after an hour. Deleted files go to the "trash" the
// Durable Object empties from R2. Limits: per room, files waiting and their total size.

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 17, 9, 0, 0);
const file = (id: string, size = 1000) => ({ id, name: `${id}.png`, mime: "image/png", size, note: null as string | null });

function room(members = ["Sathya", "Ravi", "Asha"]) {
  const r = new Room(sqlite());
  r.create("room1", members.map((label, i) => ({ label, keyHash: `h${i}` })), ROOM.ttlDefaultMs, T0);
  return r;
}
const me = (r: Room, i: number) => r.member(`h${i}`)!;
const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof RoomError);
    return e;
  }
  assert.fail("expected a RoomError");
};

test("a file goes with a message; each recipient sees it; text is optional and names the file for older apps", () => {
  const r = room();
  r.addFile(me(r, 0), file("f1", 2048), T0);
  const sent = r.send(me(r, 0), "", undefined, T0, false, "f1");
  const got = r.receive(me(r, 1), 0, T0);
  const m = got.messages.find((x) => x.seq === sent.seq)!;
  assert.deepEqual(m.file, { id: "f1", name: "f1.png", mime: "image/png", size: 2048, note: null });
  assert.match(m.text, /f1\.png/, "an app that doesn't know files still sees one was sent");
  assert.match(m.text, /save_attachment/);
  assert.deepEqual(r.message(sent.seq)?.file?.id, "f1");
});

test("only the sender's own unsent upload can be attached, and only once", () => {
  const r = room();
  r.addFile(me(r, 0), file("f1"), T0);
  assert.equal(errorOf(() => r.send(me(r, 1), "hi", undefined, T0, false, "f1")).status, 400);
  assert.equal(errorOf(() => r.send(me(r, 0), "hi", undefined, T0, false, "nope")).status, 400);
  r.send(me(r, 0), "hi", undefined, T0, false, "f1");
  assert.equal(errorOf(() => r.send(me(r, 0), "again", undefined, T0, false, "f1")).status, 400);
});

test("a file is kept until everyone it was sent to has saved it, then an hour more, then goes to the trash", () => {
  const r = room();
  r.addFile(me(r, 0), file("f1"), T0);
  r.send(me(r, 0), "", ["Ravi", "Asha"], T0, false, "f1");
  assert.ok(r.fileFor(me(r, 1), "f1"));
  assert.equal(r.fileFor(me(r, 0), "f1"), null, "the sender doesn't download their own file");
  r.savedFile(me(r, 1), "f1", T0);
  assert.ok(r.fileFor(me(r, 1), "f1"), "saved once, and still there for a second try");
  r.savedFile(me(r, 2), "f1", T0);
  assert.deepEqual(r.takeTrash(), [], "everyone saved it: it stays an hour");
  r.expire(T0 + H);
  assert.deepEqual(r.takeTrash(), ["f1"]);
  assert.deepEqual(r.takeTrash(), [], "the trash empties once taken");
});

test("confirming the message doesn't delete the file: an agent may confirm before it saves", () => {
  const r = room(["Sathya", "Ravi"]);
  r.addFile(me(r, 0), file("f1"), T0);
  const { seq } = r.send(me(r, 0), "", undefined, T0, false, "f1");
  r.receive(me(r, 1), seq, T0 + 1000);
  assert.ok(r.fileFor(me(r, 1), "f1"));
});

test("expiry: a file goes with its message lifetime; an upload never sent goes after an hour", () => {
  const r = room(["Sathya", "Ravi"]);
  r.addFile(me(r, 0), file("sent"), T0);
  r.send(me(r, 0), "", undefined, T0, false, "sent");
  r.addFile(me(r, 0), file("orphan"), T0);
  r.expire(T0 + 2 * H);
  assert.deepEqual(r.takeTrash(), ["orphan"]);
  r.expire(T0 + ROOM.ttlDefaultMs + 1);
  assert.deepEqual(r.takeTrash(), ["sent"]);
});

test("a removed member's waiting files go; files others still wait for stay", () => {
  const r = room();
  r.addFile(me(r, 0), file("onlyRavi"), T0);
  r.send(me(r, 0), "", ["Ravi"], T0, false, "onlyRavi");
  r.addFile(me(r, 0), file("both"), T0);
  r.send(me(r, 0), "", ["Ravi", "Asha"], T0, false, "both");
  r.addFile(me(r, 1), file("fromRavi"), T0);
  r.removeMember(me(r, 0), "Ravi", T0);
  assert.deepEqual(r.takeTrash().sort(), ["fromRavi", "onlyRavi"]);
  assert.ok(r.fileFor(me(r, 2), "both"));
});

test("closing: every file the room holds, for the Durable Object to delete", () => {
  const r = room();
  r.addFile(me(r, 0), file("a"), T0);
  r.addFile(me(r, 1), file("b"), T0);
  assert.deepEqual(r.allFileIds().sort(), ["a", "b"]);
});

test("limits: files waiting at once, and their total size, per room", () => {
  const r = room();
  for (let i = 0; i < ROOM.maxFiles; i++) r.addFile(me(r, 0), file(`f${i}`, 10), T0);
  assert.equal(errorOf(() => r.addFile(me(r, 0), file("one-more", 10), T0)).status, 409, "a full room, not a rate limit: programs try a 429 again");
  const big = room();
  big.addFile(me(big, 0), file("a", ROOM.filesMaxBytes - 10), T0);
  assert.equal(errorOf(() => big.addFile(me(big, 0), file("b", 11), T0)).status, 409, "the room is full; the file itself isn't too large");
  assert.doesNotThrow(() => big.canAddFile(10));
});

test("status says how many files wait, who hasn't saved theirs, and how many were never sent", () => {
  const r = room();
  assert.equal("waiting_files" in r.status(me(r, 0), T0), false, "nothing waits: nothing said");
  const MB = 1024 * 1024;
  r.addFile(me(r, 0), file("both", 2 * MB), T0);
  r.send(me(r, 0), "", undefined, T0, false, "both");
  r.addFile(me(r, 0), file("ravi", MB), T0);
  r.send(me(r, 0), "", ["Ravi"], T0, false, "ravi");
  r.addFile(me(r, 0), file("unsent", MB / 2), T0);
  const st = r.status(me(r, 2), T0);
  assert.deepEqual(st.waiting_files, { count: 3, max: 20, mb: 3.5, max_mb: 50, not_saved_by: ["Ravi", "Asha"], not_sent: 1 });
  assert.match(st.summary, / 3 of 20 files are waiting \(3\.5 of 50 MB\)\. Not saved yet by: Ravi, Asha\. 1 uploaded but not sent\./);
  r.savedFile(me(r, 2), "both", T0);
  assert.deepEqual(r.status(me(r, 0), T0).waiting_files?.not_saved_by, ["Ravi"]);
  r.savedFile(me(r, 1), "both", T0);
  r.savedFile(me(r, 1), "ravi", T0);
  assert.deepEqual(r.status(me(r, 0), T0).waiting_files, { count: 1, max: 20, mb: 0.5, max_mb: 50, not_saved_by: [], not_sent: 1 }, "saved files don't count");
  assert.match(r.status(me(r, 0), T0).summary, / 1 of 20 files is waiting \(0\.5 of 50 MB\)\. 1 uploaded but not sent\./);
});

test("a full room's refusal says who has to save files, and that trying again won't help", () => {
  const r = room();
  for (let i = 0; i < ROOM.maxFiles; i++) {
    r.addFile(me(r, 0), file(`f${i}`, 10), T0);
    if (i) r.send(me(r, 0), "", ["Asha"], T0, true, `f${i}`);
  }
  assert.equal(
    errorOf(() => r.canAddFile(10)).message,
    "This room has no space for this file, so it was not stored. 20 of 20 files are waiting (0.1 of 50 MB). Not saved yet by: Asha. 1 uploaded but not sent. Trying again won't help until some are saved or expire."
  );
});

test("the summary counts files by kind, saved and refused, without names", () => {
  const r = room(["Sathya", "Ravi"]);
  r.addFile(me(r, 0), file("f1"), T0);
  r.send(me(r, 0), "", undefined, T0, false, "f1");
  r.savedFile(me(r, 1), "f1", T0);
  r.tally("file_refused:program");
  const s = r.summary(T0 + H, null);
  assert.deepEqual(s.files, { sent: { image: 1 }, saved: 1, refused: { program: 1 } });
  assert.ok(!JSON.stringify(s).includes("f1.png"));
});

test("a room made before files gains them on first use", () => {
  const d = new DatabaseSync(":memory:");
  const old = new Room(sqlite(d));
  old.create("room1", [{ label: "A", keyHash: "h0" }, { label: "B", keyHash: "h1" }], ROOM.ttlDefaultMs, T0);
  d.exec("DROP TABLE files; DROP TABLE file_waiting; DELETE FROM kv WHERE k = 'schema'; INSERT INTO kv (k, v) VALUES ('schema', 2)");
  // messages as version 2 had them: no file column
  d.exec(`CREATE TABLE m2 (seq INTEGER PRIMARY KEY AUTOINCREMENT, sender INTEGER NOT NULL, sender_label TEXT, body TEXT NOT NULL, at INTEGER NOT NULL);
    INSERT INTO m2 SELECT seq, sender, sender_label, body, at FROM messages; DROP TABLE messages; ALTER TABLE m2 RENAME TO messages`);
  const r = new Room(sqlite(d));
  assert.ok(r.exists());
  assert.doesNotThrow(() => r.addFile(r.member("h0")!, file("f1"), T0));
  assert.doesNotThrow(() => r.send(r.member("h0")!, "", undefined, T0, false, "f1"));
});
