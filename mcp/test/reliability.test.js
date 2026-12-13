// Reliability of the npm package (from the code audit): failures are failures, slow servers time
// out, paths can't be steered, and saves never undo each other.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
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

test("a room save after a network call never undoes a change made meanwhile", async () => {
  process.env.MDSHARE_ROOM_LOG = "1";
  const oldLink = `https://agents.mdshare.live/r/${ROOM}?key=${MINE}`;
  const newKey = `mbr_${"n".repeat(32)}`;
  await saveRoom({ id: ROOM, label: "Sathya", url: oldLink, joined_at: "2026-12-13T00:00:00Z" });
  globalThis.fetch = async (url) => {
    // while this receive is in flight, the user re-joins with a new link (e.g. after a re-invite)
    await saveRoom({ id: ROOM, label: "Sathya", url: `https://agents.mdshare.live/r/${ROOM}?key=${newKey}`, joined_at: "2026-12-14T00:00:00Z" });
    return new Response(JSON.stringify({ messages: [{ seq: 3, from: "Ravi", text: "hi", at: "2026-12-14T00:00:00Z" }], has_more: false, cursor: 3, expired: [], members: [] }), { status: 200 });
  };
  await handleTool("receive_messages", { room: ROOM });
  const saved = JSON.parse(await readFile(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).find((r) => r.id === ROOM);
  assert.ok(saved.url.includes(newKey), "the re-join survives");
  assert.equal(saved.logged, 3, "and the log position is recorded");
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
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await readFile(out, "utf-8"), "unset");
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
  await updateRoomLogged(ROOM, 5);
  const after = JSON.parse(await readFile(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8")).find((r) => r.id === ROOM);
  assert.equal(after.logged, 11, "never backwards");
});
