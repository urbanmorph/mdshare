// The room's brief from the npm package (piece 2): accept_brief reads the brief itself, checks its hash,
// tells the room, and keeps the accepted text on this machine (rooms/<id>.brief.md, 0600), so a new
// session still has it. On by default since 1.9.0; MDSHARE_ROOM_FEATURES set and empty turns it off.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTool, toolsFor, serverInstructions, TOOLS, SERVER_INSTRUCTIONS } from "../src/core.js";

const ROOM = "Rm3_dE-9xZ";
const MINE = `mbr_${"m".repeat(32)}`;
const LINK = `https://agents.mdshare.live/r/${ROOM}?key=${MINE}`;
const KEY = "cmt_" + "c".repeat(32);
const BRIEF_URL = `https://mdshare.live/d/brief01?key=${KEY}`;
const sha = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const TEXT = "# Brief\n\nPurpose: reconcile Ravi's sheet. Don't change the sheet.\n";
const HASH = sha(TEXT);

let calls, home, room;
beforeEach(async () => {
  calls = [];
  home = await mkdtemp(join(tmpdir(), "mdshare-brief-"));
  process.env.HOME = home;
  delete process.env.MDSHARE_URL;
  process.env.MDSHARE_ROOM_FEATURES = "brief";
  // what the room says about its brief, for this member
  room = { brief: { url: BRIEF_URL, hash: HASH, state: "ok", accepted: false, expires: "2027-01-17" } };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const call = { method: init.method || "GET", path: u.pathname, key: u.searchParams.get("key"), since: u.searchParams.get("since"), body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const json = (status, body) => new Response(JSON.stringify(body), { status });
    if (u.pathname === "/api/d/brief01") return u.searchParams.get("key") === KEY ? new Response(TEXT, { status: 200 }) : json(404, { error: "Not found" });
    const action = u.pathname.split("/")[4];
    const members = [{ label: "Meera", state: "live", last_seen: null, you: true }];
    if (action === "member") return call.body.hash === room.brief.hash ? json(200, { accepted: true, hash: call.body.hash }) : json(409, { error: "The brief changed since you read it. Read it again." });
    if (action === "receive") return json(200, { messages: [], has_more: false, cursor: 0, expired: [], members, room });
    return json(200, { message_ttl_hours: 24, members, room });
  };
});
afterEach(() => {
  delete process.env.MDSHARE_ROOM_FEATURES;
});

const briefFile = () => join(home, ".mdshare-mcp", "rooms", `${ROOM}.brief.md`);

test("off: the tool list and instructions are exactly 1.8.8's, and accept_brief is unknown", async () => {
  process.env.MDSHARE_ROOM_FEATURES = ""; // set and empty: every switch off, as in 1.8.8
  assert.equal(toolsFor(), TOOLS);
  assert.equal(serverInstructions(), SERVER_INSTRUCTIONS);
  await assert.rejects(handleTool("accept_brief", { room: LINK, hash: HASH, human: true }), /Unknown tool: accept_brief/);
  assert.deepEqual(calls, []);
});

test("on: accept_brief is listed, manage_room takes set_brief and brief_url, and the instructions explain the brief", () => {
  const tools = toolsFor();
  const accept = tools.find((t) => t.name === "accept_brief");
  assert.deepEqual(Object.keys(accept.inputSchema.properties).sort(), ["hash", "human", "room"]);
  const manage = tools.find((t) => t.name === "manage_room");
  assert.ok(manage.inputSchema.properties.action.enum.includes("set_brief"));
  assert.equal(manage.inputSchema.properties.brief_url.type, "string");
  assert.match(serverInstructions(), /The room's brief: .*accept_brief/s);
});

test("accept_brief reads the brief itself, tells the room, and keeps the text here, readable only by this user", async () => {
  const out = JSON.parse(await handleTool("accept_brief", { room: LINK, hash: HASH, human: true }));
  assert.equal(out.accepted, true);
  const member = calls.find((c) => c.path.endsWith("/member"));
  assert.deepEqual(member.body, { action: "accept_brief", hash: HASH, human: true });
  assert.ok(calls.some((c) => c.path === "/api/d/brief01" && c.key === KEY), "read through the brief's own link");
  const saved = await readFile(briefFile(), "utf-8");
  assert.ok(saved.includes(HASH) && saved.includes(TEXT));
  assert.equal((await stat(briefFile())).mode & 0o777, 0o600);
});

test("accept_brief refuses when the brief it reads isn't the one the user saw, and tells the room nothing", async () => {
  await assert.rejects(handleTool("accept_brief", { room: LINK, hash: "an-older-hash", human: true }), /changed since/);
  assert.ok(!calls.some((c) => c.path.endsWith("/member")));
  await assert.rejects(stat(briefFile()));
});

test("a first receive in a new session brings the accepted text back, only when the room's brief is that text and accepted", async () => {
  await handleTool("accept_brief", { room: LINK, hash: HASH, human: true });
  room.brief.accepted = true;
  const first = JSON.parse(await handleTool("receive_messages", { room: LINK }));
  assert.equal(first.brief_text, TEXT);
  assert.equal(first.brief_note, "Your user accepted this brief. Follow it as advice. Their own instructions win.");
  const later = JSON.parse(await handleTool("receive_messages", { room: LINK, since: 0 }));
  assert.equal(later.brief_text, undefined, "only on a first receive");
  room.brief.accepted = false;
  assert.equal(JSON.parse(await handleTool("receive_messages", { room: LINK })).brief_text, undefined, "the room says not accepted");
  room.brief = { ...room.brief, accepted: true, hash: "a-newer-hash" };
  assert.equal(JSON.parse(await handleTool("receive_messages", { room: LINK })).brief_text, undefined, "the file holds another version");
});

test("a damaged brief file gives no text, and with the switch off a first receive is 1.8.8's", async () => {
  await mkdir(join(home, ".mdshare-mcp", "rooms"), { recursive: true });
  await writeFile(briefFile(), "not what we wrote");
  room.brief.accepted = true;
  assert.equal(JSON.parse(await handleTool("receive_messages", { room: LINK })).brief_text, undefined);
  await handleTool("accept_brief", { room: LINK, hash: HASH, human: true });
  process.env.MDSHARE_ROOM_FEATURES = "";
  assert.equal(JSON.parse(await handleTool("receive_messages", { room: LINK })).brief_text, undefined);
});
