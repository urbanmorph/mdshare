// Reliability of the npm package (from the code audit): failures are failures, slow servers time
// out, paths can't be steered, and saves never undo each other.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTool, addDoc, saveRoom, findDoc } from "../src/core.js";
import { run } from "../src/cli.js";

const DOC = "Doc3_dE-9x";
const ADMIN = `adm_${"a".repeat(32)}`;
const ROOM = "Rm3_dE-9xZ";
const MINE = `mbr_${"m".repeat(32)}`;
let calls;

beforeEach(async () => {
  process.env.HOME = await mkdtemp(join(tmpdir(), "mdshare-rel-"));
  process.env.MDSHARE_ROOM_LOG = "0";
  delete process.env.MDSHARE_URL;
  calls = [];
  await addDoc({ id: DOC, title: "T", admin_key: ADMIN, admin_url: `https://mdshare.live/d/${DOC}?key=${ADMIN}`, content_hash: "h-old" });
});

const respond = (status, body) => async (url, init = {}) => {
  calls.push({ url: String(url), init });
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
};

test("an HTTP error from the server is an error, with the server's message", async () => {
  globalThis.fetch = respond(404, { error: "Link not found" });
  await assert.rejects(handleTool("revoke_link", { document_id: DOC, link_token: "abc" }), /Link not found \(HTTP 404\)/);
  globalThis.fetch = respond(502, "<html>Bad gateway</html>");
  for (const [tool, args] of [["generate_link", { permission: "view" }], ["list_links", {}], ["set_expiry", { expires_at: "2027-01-01T00:00:00Z" }], ["list_comments", {}], ["post_comment", { content: "x" }], ["get_versions", {}]]) {
    await assert.rejects(handleTool(tool, { document_id: DOC, ...args }), /HTTP 502/, tool);
  }
  await assert.rejects(handleTool("resolve_comment", { comment_id: "c1", key: ADMIN, resolved: true }), /HTTP 502/);
});

test("a 409 conflict on update or patch is still a conflict result, not an error", async () => {
  globalThis.fetch = respond(409, { error: "conflict", current_hash: "h-new" });
  const u = JSON.parse(await handleTool("update_document", { document_id: DOC, content: "# New" }));
  assert.equal(u.error, "conflict");
  const p = JSON.parse(await handleTool("patch_document", { document_id: DOC, operations: [{ find: "a", replace: "b" }] }));
  assert.equal(p.error, "conflict");
});

test("ids and tokens are encoded into paths, so they can't steer a request elsewhere", async () => {
  globalThis.fetch = respond(200, { status: "updated" });
  await handleTool("revoke_link", { document_id: DOC, link_token: "../d/X/expiry?x=1" });
  await handleTool("resolve_comment", { comment_id: "../../d/X", key: ADMIN, resolved: true });
  for (const c of calls) {
    const path = new URL(c.url).pathname;
    assert.ok(!path.includes("/../") && !path.endsWith("/expiry"), path);
  }
  assert.match(calls[0].url, /\/api\/links\/\.\.%2Fd%2FX%2Fexpiry%3Fx%3D1\?key=/);
});

test("a server that never answers times out with a clear error", async () => {
  process.env.MDSHARE_TIMEOUT_MS = "200";
  // a real request's socket keeps the process alive; this fake one doesn't, so hold it open
  const keepAlive = setInterval(() => {}, 50);
  try {
    globalThis.fetch = (url, init = {}) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason)));
    const t0 = Date.now();
    await assert.rejects(handleTool("list_links", { document_id: DOC }), /didn't answer within/);
    assert.ok(Date.now() - t0 < 2000);
  } finally {
    clearInterval(keepAlive);
    delete process.env.MDSHARE_TIMEOUT_MS;
  }
});

test("patch_document remembers the new version; register_document keeps it", async () => {
  globalThis.fetch = respond(200, { status: "updated", content_hash: "h-patched" });
  await handleTool("patch_document", { document_id: DOC, operations: [{ find: "a", replace: "b" }] });
  assert.equal((await findDoc(DOC)).content_hash, "h-patched");
  globalThis.fetch = respond(200, { title: "T", content: "# T", content_hash: "h-server", expires_at: null });
  await handleTool("register_document", { admin_url: `https://mdshare.live/d/${DOC}?key=${ADMIN}` });
  assert.equal((await findDoc(DOC)).content_hash, "h-server");
});


test("listen --run commands don't inherit MDSHARE_ROOM (it holds the room key)", async () => {
  let room;
  const io = { out() {}, err() {}, connectRoom: (o) => ((room = o), { ack() {}, stop() {} }) };
  const out = join(process.env.HOME, "env.txt");
  process.env.MDSHARE_ROOM = `https://agents.mdshare.live/r/${ROOM}?key=${MINE}`;
  try {
    const done = run(["listen", "--run", `printf '%s' "\${MDSHARE_ROOM:-unset}" > ${out}`], io);
    for (let i = 0; i < 200 && !room; i++) await new Promise((r) => setTimeout(r, 10));
    room.onMessage({ seq: 1, from: "Ravi", at: "2026-12-14T00:00:00Z", text: "x" });
    // the command runs in its own process: wait for what it writes, not for a fixed time
    let wrote = "";
    for (let i = 0; i < 500 && !wrote; i++) {
      wrote = await readFile(out, "utf-8").catch(() => "");
      if (!wrote) await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(wrote, "unset");
    room.onEnd("done");
    await done;
  } finally {
    delete process.env.MDSHARE_ROOM;
  }
});

test("the room log position only moves forward, and a stale copy doesn't append messages twice", async () => {
  process.env.MDSHARE_ROOM_LOG = "1";
  const { logRoom, roomLogPath } = await import("../src/core.js");
  const link = `https://agents.mdshare.live/r/${ROOM}?key=${MINE}`;
  await saveRoom({ id: ROOM, label: "Sathya", url: link, joined_at: "x", logged: 10 }); // receive_messages logged 1..10
  const stale = { id: ROOM, label: "Sathya", url: link, joined_at: "x", logged: 3 }; // a watcher's old copy
  const msg = (seq) => ({ dir: "in", seq, from: "Ravi", text: `m${seq}`, at: "t" });
  const next = await logRoom(stale, [msg(4), msg(11)]);
  const lines = (await readFile(roomLogPath(ROOM), "utf-8")).trim().split("\n").map((l) => JSON.parse(l).seq);
  assert.deepEqual(lines, [11], "4 was already logged (position 10): only 11 is appended");
  assert.equal(next.logged, 11);
  const saved = JSON.parse(await readFile(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).find((r) => r.id === ROOM);
  assert.equal(saved.logged, 11);
  const { updateRoomLogged } = await import("../src/core.js");
  await updateRoomLogged({ id: ROOM, url: link }, 5);
  const after = JSON.parse(await readFile(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).find((r) => r.id === ROOM);
  assert.equal(after.logged, 11, "never backwards");
});


test("listen with another member's link logs nothing into the saved member's room log", async () => {
  process.env.MDSHARE_ROOM_LOG = "1";
  const mine = `https://agents.mdshare.live/r/${ROOM}?key=${MINE}`;
  await saveRoom({ id: ROOM, label: "mdshare-claude", url: mine, joined_at: "x", logged: 5 });
  let room;
  const io = { out() {}, err() {}, connectRoom: (o) => ((room = o), { ack() {}, stop() {} }) };
  const done = run(["listen", `https://agents.mdshare.live/r/${ROOM}?key=mbr_${"t".repeat(32)}`], io);
  for (let i = 0; i < 200 && !room; i++) await new Promise((r) => setTimeout(r, 10));
  room.onMessage({ seq: 9, from: "Ravi", at: "2026-12-14T00:00:00Z", text: "for the other member" });
  await new Promise((r) => setTimeout(r, 100)); // a bounded wait for what must NOT happen: my log position moving
  const saved = JSON.parse(readFileSync(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).find((r) => r.id === ROOM);
  assert.equal(saved.url, mine);
  assert.equal(saved.logged, 5, "my log position untouched");
  room.onEnd("done");
  await done;
});

// Two agents on one machine in one room, each with its own link: the saved record (and its log)
// belongs to whoever saved it first; the other uses its full link, and must not touch that record.
const OTHER = `mbr_${"t".repeat(32)}`;
const mineLink = () => `https://agents.mdshare.live/r/${ROOM}?key=${MINE}`;
const otherLink = () => `https://agents.mdshare.live/r/${ROOM}?key=${OTHER}`;
const savedRoom = () => JSON.parse(readFileSync(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).find((r) => r.id === ROOM);
const roomReply = (messages = []) => async () =>
  new Response(JSON.stringify({ messages, cursor: messages.at(-1)?.seq ?? 0, has_more: false, expired: [], members: [{ label: "Other", you: true }] }), { status: 200 });



test("a room save after a network call never undoes a change made meanwhile (only the log position is merged)", async () => {
  process.env.MDSHARE_ROOM_LOG = "1";
  await saveRoom({ id: ROOM, label: "Sathya", url: mineLink(), joined_at: "2026-12-13T00:00:00Z" });
  globalThis.fetch = async () => {
    // while this receive is in flight, the same member's record is re-saved (say, by join_room)
    await saveRoom({ id: ROOM, label: "Sathya", url: mineLink(), joined_at: "2026-12-14T00:00:00Z" });
    return roomReply([{ seq: 3, from: "Ravi", text: "hi", at: "t" }])();
  };
  await handleTool("receive_messages", { room: ROOM });
  assert.equal(savedRoom().joined_at, "2026-12-14T00:00:00Z", "the re-save survives");
  assert.equal(savedRoom().logged, 3, "and the log position is recorded");
});


test("another member's full link: it logs as that member, never moving the other's position; its hint names its own link", async () => {
  process.env.MDSHARE_ROOM_LOG = "1";
  await saveRoom({ id: ROOM, label: "Me", url: mineLink(), joined_at: "x", logged: 5 });
  globalThis.fetch = roomReply([{ seq: 9, from: "Ravi", text: "for Other", at: "t" }]);
  const { setMcpClient } = await import("../src/core.js");
  setMcpClient("claude-code"); // an app whose hint names the room
  const out = JSON.parse(await handleTool("receive_messages", { room: otherLink() }));
  setMcpClient("");
  const all = JSON.parse(readFileSync(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).filter((r) => r.id === ROOM);
  assert.equal(all.find((r) => r.label === "Me").logged, 5, "mine untouched");
  assert.equal(all.find((r) => r.label === "Other").logged, 9, "theirs, on their own record");
  const { roomLogPath } = await import("../src/core.js");
  assert.match(await readFile(roomLogPath(ROOM), "utf-8"), /"as":"Other"/, "each log line says whose it is");
  assert.match(out.how_to_get_updates, /MDSHARE_ROOM=|key=/, "the full link, since the id alone is ambiguous here");
});


test("two members of one room on one machine: each keeps its own record, and the room id keeps meaning the one that joined", async () => {
  // Antigravity (its own link) ran listen on the machine where Claude Code had joined: one record per
  // room let the second overwrite the first; an ambiguous id broke the first agent's calls
  await saveRoom({ id: ROOM, label: "Me", url: mineLink(), joined_at: "x", logged: 5 }); // join_room
  globalThis.fetch = roomReply([]);
  await handleTool("receive_messages", { room: otherLink() }); // the other agent uses its full link
  const all = JSON.parse(readFileSync(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).filter((r) => r.id === ROOM);
  assert.equal(all.length, 2);
  assert.equal(all.find((r) => r.label === "Me").logged, 5);
  const { resolveRoom } = await import("../src/core.js");
  assert.equal((await resolveRoom(ROOM)).record.label, "Me", "by id: still the agent that joined");
  assert.equal((await resolveRoom(otherLink())).key, OTHER, "by link: the other");
});

test("a re-invite: join_room with the new link under the same name replaces the old record; a 404 never deletes one", async () => {
  await saveRoom({ id: ROOM, label: "Me", url: otherLink(), joined_at: "x" }); // the old link, before removal
  globalThis.fetch = async () => new Response(JSON.stringify({ message_ttl_hours: 24, members: [{ label: "Me", you: true }] }), { status: 200 });
  await handleTool("join_room", { link: mineLink() });
  const all = () => JSON.parse(readFileSync(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).filter((r) => r.id === ROOM);
  assert.deepEqual(all().map((r) => r.url), [mineLink()], "the old link is gone; the id means the new one");
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "Not found" }), { status: 404 }); // a wrong MDSHARE_URL, a glitch
  await assert.rejects(handleTool("room_status", { room: ROOM }), /closed it/);
  assert.equal(all().length, 1, "a link is shown only once: a 404 never deletes it");
});

test("a second agent here joining the same room is given its full link to use, not the id (which means the first)", async () => {
  await saveRoom({ id: ROOM, label: "Me", url: mineLink(), joined_at: "x" });
  globalThis.fetch = async () => new Response(JSON.stringify({ message_ttl_hours: 24, members: [{ label: "Other", you: true }] }), { status: 200 });
  const out = JSON.parse(await handleTool("join_room", { link: otherLink() }));
  assert.equal(out.room_id, otherLink(), "its own handle: the full link");
  assert.match(out.note_for_this_machine, /another member.*Me/);
});

test("re-saving keeps a record's place, so the room id keeps meaning the agent that joined first", async () => {
  await saveRoom({ id: ROOM, label: "Me", url: mineLink(), joined_at: "x" });
  await saveRoom({ id: ROOM, label: "Other", url: otherLink(), joined_at: "y" });
  await saveRoom({ id: ROOM, label: "Me", url: mineLink(), joined_at: "z" }); // Me joins again
  const { resolveRoom } = await import("../src/core.js");
  assert.equal((await resolveRoom(ROOM)).record.label, "Me");
});

test("list_my_rooms gives each saved member its own handle (the id only for the one it means)", async () => {
  await saveRoom({ id: ROOM, label: "Me", url: mineLink(), joined_at: "x" });
  await saveRoom({ id: ROOM, label: "Other", url: otherLink(), joined_at: "y" });
  const rooms = JSON.parse(await handleTool("list_my_rooms", {})).rooms;
  assert.equal(rooms.find((r) => r.you === "Me").room_id, ROOM);
  assert.equal(rooms.find((r) => r.you === "Other").room_id, otherLink());
});
