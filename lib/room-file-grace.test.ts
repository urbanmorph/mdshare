import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Room, ROOM } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";

// A saved file can be fetched again for an hour (lib/room.ts, ROOM.fileGraceMs). A download that
// fails on the way, or a write to disk after it, must not use the file up. A file is deleted when its
// message lifetime ends, or an hour after the last member it was sent to saved it, whichever is first.

const M = 60_000;
const H = 60 * M;
const T0 = Date.UTC(2026, 11, 20, 9, 0, 0);
const file = (id: string, size = 1000) => ({ id, name: `${id}.png`, mime: "image/png", size, note: null as string | null });

function room(members = ["Sathya", "Ravi", "Asha"], ttl = ROOM.ttlDefaultMs) {
  const sql = sqlite();
  const r = new Room(sql);
  r.create("room1", members.map((label, i) => ({ label, keyHash: `h${i}` })), ttl, T0);
  return { r, sql };
}
const me = (r: Room, i: number) => r.member(`h${i}`)!;
/** nextWake with the usage counts written, so the file times are what it reports */
const wake = (r: Room, now: number) => {
  r.clearStats(r.peekStats());
  return r.nextWake(now).nextAt;
};
const sent = (r: Room, id: string, to: string[] | undefined, at = T0, size = 1000) => {
  r.addFile(me(r, 0), file(id, size), at);
  r.send(me(r, 0), "", to, at, false, id);
};

test("the grace is an hour, in ROOM", () => {
  assert.equal(ROOM.fileGraceMs, H);
});

test("a member who saved a file can fetch it again; one it wasn't sent to still can't", () => {
  const { r } = room();
  sent(r, "f1", ["Ravi"]);
  r.savedFile(me(r, 1), "f1", T0 + M);
  assert.ok(r.fileFor(me(r, 1), "f1"), "saved once, still there for a second try");
  r.savedFile(me(r, 1), "f1", T0 + 2 * M);
  assert.ok(r.fileFor(me(r, 1), "f1"), "and a third");
  assert.equal(r.fileFor(me(r, 2), "f1"), null, "Asha wasn't sent it");
  assert.equal(r.fileFor(me(r, 0), "f1"), null, "the sender doesn't download their own file");
  assert.deepEqual(r.takeTrash(), []);
});

test("deleted an hour after the last member saved it, by the alarm; nextWake knows when", () => {
  const { r } = room();
  sent(r, "f1", ["Ravi", "Asha"]);
  r.savedFile(me(r, 1), "f1", T0 + 5 * M);
  r.savedFile(me(r, 2), "f1", T0 + 10 * M);
  assert.equal(wake(r, T0 + 11 * M), T0 + 10 * M + H, "the earliest grace end");
  r.expire(T0 + 10 * M + H - 1);
  assert.deepEqual(r.takeTrash(), [], "not yet");
  assert.ok(r.fileFor(me(r, 1), "f1"));
  r.expire(T0 + 10 * M + H);
  assert.deepEqual(r.takeTrash(), ["f1"]);
  assert.equal(r.fileFor(me(r, 1), "f1"), null);
});

test("while someone it was sent to hasn't saved it, the hour doesn't start", () => {
  const { r } = room();
  sent(r, "f1", ["Ravi", "Asha"]);
  r.savedFile(me(r, 1), "f1", T0 + M);
  r.expire(T0 + 3 * H);
  assert.deepEqual(r.takeTrash(), []);
  assert.ok(r.fileFor(me(r, 2), "f1"));
});

test("the message lifetime still wins when it ends first", () => {
  const { r } = room(["Sathya", "Ravi"], H);
  sent(r, "f1", undefined);
  r.savedFile(me(r, 1), "f1", T0 + 50 * M);
  assert.equal(wake(r, T0 + 51 * M), T0 + H, "the lifetime ends before the grace");
  r.expire(T0 + H + 1);
  assert.deepEqual(r.takeTrash(), ["f1"]);
});

test("a member's first save counts once; saving again counts nothing", () => {
  const { r } = room();
  sent(r, "f1", ["Ravi"]);
  r.savedFile(me(r, 1), "f1", T0 + M);
  r.savedFile(me(r, 1), "f1", T0 + 2 * M);
  r.savedFile(me(r, 1), "f1", T0 + 3 * M);
  assert.equal(r.summary(T0 + 4 * M, null).files.saved, 1);
});

test("caps: files everyone saved don't count toward the 20, and make way for a new upload by size", () => {
  const { r } = room(["Sathya", "Ravi"]);
  for (let i = 0; i < ROOM.maxFiles; i++) {
    sent(r, `s${i}`, undefined, T0 + i);
    r.savedFile(me(r, 1), `s${i}`, T0 + M + i);
  }
  r.canAddFile(1000); // 20 saved files don't block a 21st
  r.addFile(me(r, 0), file("new"), T0 + 2 * M);
  assert.deepEqual(r.takeTrash(), [], "nothing dropped: the bytes fit");

  // the byte cap: saved files go, oldest saved first, until the new one fits; unsaved ones never
  const { r: q } = room(["Sathya", "Ravi"]);
  const big = 15 * 1024 * 1024;
  sent(q, "old", undefined, T0, big);
  sent(q, "mid", undefined, T0 + 1, big);
  sent(q, "open", undefined, T0 + 2, big);
  q.savedFile(me(q, 1), "mid", T0 + M); // saved first, so the oldest saved
  q.savedFile(me(q, 1), "old", T0 + 2 * M);
  q.addFile(me(q, 0), file("next", 10 * 1024 * 1024), T0 + 3 * M); // 45 + 10 > 50: one saved file must go
  assert.deepEqual(q.takeTrash(), ["mid"]);
  assert.ok(q.fileFor(me(q, 1), "open"), "an unsaved file is never dropped for room");
  // still too big with every saved file gone: refused, and nothing dropped
  assert.throws(() => q.canAddFile(30 * 1024 * 1024), /MB of 50 MB/);
  assert.deepEqual(q.takeTrash(), []);
});

test("a removed member: their unsaved files stop holding the hour back; files nobody else had go at once", () => {
  const { r } = room();
  sent(r, "both", ["Ravi", "Asha"]);
  sent(r, "asha", ["Asha"]);
  r.savedFile(me(r, 1), "both", T0 + M);
  r.removeMember(me(r, 0), "Asha", T0 + 2 * M);
  assert.deepEqual(r.takeTrash(), ["asha"], "sent only to her: gone with her, as today");
  assert.ok(r.fileFor(me(r, 1), "both"), "Ravi saved it: his hour starts now");
  r.expire(T0 + 2 * M + H);
  assert.deepEqual(r.takeTrash(), ["both"]);
});

test("the download route: a second download works within the hour, including after a first one that failed on the way", async () => {
  const store = new Map<string, Uint8Array>();
  let failNext = false;
  const effects: Effects = {
    delivered() {},
    removed() {},
    closed: async () => {},
    putFile: async (id, bytes) => void store.set(id, bytes),
    getFile: async (id) => {
      const b = store.get(id) ?? null;
      if (b && failNext) {
        failNext = false;
        // the bytes start, then the connection drops: the reader sees an error
        return new ReadableStream({ start: (c) => c.error(new Error("connection lost")) });
      }
      return b as BodyInit | null;
    },
  };
  const room = new Room(sqlite());
  const members = await Promise.all(["mbr_host", "mbr_ravi"].map(async (k, i) => ({ label: ["Sathya", "Ravi"][i], key_hash: await hashToken(k) })));
  await roomRequest(room, "g1", new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: "g1", ttl_ms: 24 * H, members }) }), T0);
  const call = (action: string, key: string, init: { body?: BodyInit; query?: string; headers?: Record<string, string> } = {}, at = T0) =>
    roomRequest(room, "g1", new Request(`https://room/${action}${init.query ?? ""}`, { method: init.body === undefined ? "GET" : "POST", headers: { "x-room-key": key, ...init.headers }, body: init.body }), at, effects);
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
  const up = (await (await call("upload", "mbr_host", { body: new Blob([png]), headers: { "x-file-name": "a.png" } })).json()) as { file_id: string };
  await call("send", "mbr_host", { body: JSON.stringify({ text: "here", file_id: up.file_id }) });
  failNext = true;
  const first = await call("file", "mbr_ravi", { query: `?file=${up.file_id}` }, T0 + M);
  assert.equal(first.status, 200);
  await assert.rejects(first.arrayBuffer(), "the first download breaks on the way");
  const second = await call("file", "mbr_ravi", { query: `?file=${up.file_id}` }, T0 + 2 * M);
  assert.equal(second.status, 200, "the second try gets the file");
  assert.deepEqual(new Uint8Array(await second.arrayBuffer()), png);
  assert.deepEqual(room.takeTrash(), []);
  assert.equal(room.summary(T0 + 3 * M, null).files.saved, 1, "counted once");
});

test("schema: version 5 adds the columns, safe to run twice; a version-3 room still opens", () => {
  const { r, sql } = room(["Sathya", "Ravi"]);
  sent(r, "f1", undefined);
  const cols = (t: string) => sql.exec(`SELECT name FROM pragma_table_info('${t}')`).toArray().map((c) => (c as { name: string }).name);
  assert.ok(cols("files").includes("saved_at"));
  assert.ok(cols("file_waiting").includes("saved_at"));
  // as if a rolled-back deploy left it marked older: the upgrade runs again and changes nothing
  sql.exec("UPDATE kv SET v = ? WHERE k = ?", 4, "schema");
  const again = new Room(sql);
  assert.ok(again.exists());
  assert.ok(again.fileFor(again.member("h1")!, "f1"));
  assert.equal((sql.exec("SELECT v FROM kv WHERE k = ?", "schema").toArray()[0] as { v: number }).v, 5);
  const v3 = JSON.parse(readFileSync(new URL("./test-fixtures/room-v3.json", import.meta.url), "utf8"));
  assert.ok(v3, "the version-3 fixture is covered by room-foundation.test.ts; here it must still parse");
});

test("rollback: older code reading a room this code touched strands no file", () => {
  // what the previous code ran, word for word: its fileFor, savedFile and expiry
  const OLD_FILE_FOR = "SELECT f.id FROM files f JOIN file_waiting w ON w.file = f.id WHERE f.id = ? AND w.member = ?";
  const OLD_SAVED = "DELETE FROM file_waiting WHERE member = ? AND file = ? RETURNING file";
  const OLD_LEFT = "SELECT 1 FROM file_waiting WHERE file = ?";
  const OLD_EXPIRE = "SELECT id FROM files WHERE at < ? OR (seq IS NULL AND at < ?)";
  const { r, sql } = room(["Sathya", "Ravi", "Asha"], H);
  sent(r, "f1", ["Ravi", "Asha"]);
  r.savedFile(me(r, 1), "f1", T0 + M); // Ravi saved under the new code
  const rows = (q: string, ...a: unknown[]) => sql.exec(q, ...a).toArray();
  // older code: Ravi may fetch again (his row is still there), and Asha as before
  assert.equal(rows(OLD_FILE_FOR, "f1", 1).length, 1);
  assert.equal(rows(OLD_FILE_FOR, "f1", 2).length, 1);
  // older code's saves remove the rows; with none left it deletes the file, as it always did
  rows(OLD_SAVED, 1, "f1");
  rows(OLD_SAVED, 2, "f1");
  assert.equal(rows(OLD_LEFT, "f1").length, 0);
  // and a file whose last save the new code took (all rows kept, saved) still goes with its lifetime
  sent(r, "f2", ["Ravi"]);
  r.savedFile(me(r, 1), "f2", T0 + M);
  assert.deepEqual(rows(OLD_EXPIRE, T0 + H + 1 - H, T0 + H + 1 - ROOM.orphanFileMs).map((x) => (x as { id: string }).id).sort(), ["f1", "f2"].sort(), "older code's expiry still finds them at their lifetime");
  // and this code, opening the room again after older code removed rows, carries on
  assert.equal(r.fileFor(me(r, 1), "f1"), null, "older code's last save emptied it; this code doesn't resurrect access");
});

test("every place that says when a file is deleted says the new rule; none says the old one", () => {
  const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  const places = ["mcp/src/room-format.js", "mcp/src/core.js", "mcp/src/tools.js", "lib/hosted-mcp.ts", "lib/docs-content.ts", "src/pages/agent-rooms.astro", "src/pages/privacy.astro", "mcp/README.md", "public/llms.txt"];
  const old = /(waits|kept) (in the room )?until every(one it was sent to has saved it|\s+recipient saves it)(, or until it expires\.|, then it is deleted| or its)|once everyone it was sent to has (saved )?it, it('s| is) deleted|deleted once everyone it was sent to has saved it/;
  for (const f of places) {
    const s = read(f);
    assert.doesNotMatch(s, old, `${f}: the old rule`);
    assert.match(s, /an hour after (everyone it was sent to has|every\s+recipient\s+saves)/, `${f}: the new rule`);
  }
  assert.match(read("src/pages/privacy.astro"), /until about an hour after every\s+recipient\s+saves it/, "true as written: the room's timer deletes it at the hour, give or take the timer");
  assert.match(read("mcp/src/room-format.js"), /\$\{FILE_KEPT\}/, "both servers' file hint, from one sentence");
});
