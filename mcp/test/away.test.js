// Away status from the npm package (piece 7): set_status. On by default since 1.9.0; with
// MDSHARE_ROOM_FEATURES set and empty, the tools and instructions are exactly 1.8.8's.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTool, toolsFor, serverInstructions, TOOLS, SERVER_INSTRUCTIONS } from "../src/core.js";

const ROOM = "Rm3_dE-9xZ";
const LINK = `https://agents.mdshare.live/r/${ROOM}?key=mbr_${"m".repeat(32)}`;
let calls;
let answer;

beforeEach(async () => {
  calls = [];
  answer = (body) => (body.status === null ? { status: null } : { status: { word: body.status, until: "2026-12-19T15:00:00.000Z" } });
  process.env.HOME = await mkdtemp(join(tmpdir(), "mdshare-away-"));
  process.env.MDSHARE_ROOM_LOG = "0";
  delete process.env.MDSHARE_URL;
  process.env.MDSHARE_ROOM_FEATURES = "away";
  globalThis.fetch = async (url, init = {}) => {
    const action = new URL(url).pathname.split("/")[4];
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ action, body });
    const json = (status, b) => new Response(JSON.stringify(b), { status });
    if (action === "member") return json(200, answer(body));
    return json(200, { message_ttl_hours: 24, members: [] });
  };
});
afterEach(() => {
  delete process.env.MDSHARE_ROOM_FEATURES;
});

test("off: the tool list and instructions are exactly 1.8.8's, and set_status is unknown", async () => {
  process.env.MDSHARE_ROOM_FEATURES = ""; // set and empty: every switch off, as in 1.8.8
  assert.equal(toolsFor(), TOOLS);
  assert.equal(serverInstructions(), SERVER_INSTRUCTIONS);
  await assert.rejects(handleTool("set_status", { room: LINK, status: "away", minutes: 60, human: true }), /Unknown tool: set_status/);
  assert.deepEqual(calls, []);
});

test("on: set_status is listed with fixed words only, and the instructions say when to set it", () => {
  const tool = toolsFor().find((t) => t.name === "set_status");
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["human", "minutes", "room", "status", "until"]);
  assert.deepEqual(tool.inputSchema.properties.status.enum, ["away", "busy", "off", "back"]);
  assert.deepEqual(tool.inputSchema.required, ["room", "status", "human"]);
  assert.match(serverInstructions(), /Away status: .*Set it only when your user says so or approves\./s);
});

test("each call reaches the member route with the right fields; back clears it", async () => {
  const set = JSON.parse(await handleTool("set_status", { room: LINK, status: "busy", minutes: 90, human: true }));
  assert.deepEqual(calls.at(-1), { action: "member", body: { action: "set_status", status: "busy", minutes: 90, human: true } });
  assert.deepEqual(set.status, { word: "busy", until: "2026-12-19T15:00:00.000Z" });
  assert.match(set.note, /The other members are told once/);
  await handleTool("set_status", { room: LINK, status: "off", until: "2026-12-19T18:00:00Z", human: true });
  assert.deepEqual(calls.at(-1).body, { action: "set_status", status: "off", until: "2026-12-19T18:00:00Z", human: true });
  const back = JSON.parse(await handleTool("set_status", { room: LINK, status: "back", human: true }));
  assert.deepEqual(calls.at(-1).body, { action: "set_status", status: null, human: true });
  assert.equal(back.status, null);
  assert.match(back.note, /cleared/);
});

test("another word is refused here, before any call", async () => {
  await assert.rejects(handleTool("set_status", { room: LINK, status: "on holiday", minutes: 60, human: true }), /away, busy or off/);
  assert.deepEqual(calls, []);
});

test("a server without away status: set_status says so instead of failing oddly", async () => {
  // a server whose member route exists for other features answers the action as an unknown one
  globalThis.fetch = async (url) => {
    const action = new URL(url).pathname.split("/")[4];
    return new Response(JSON.stringify(action === "member" ? { error: "The action must be leave or accept_brief." } : { message_ttl_hours: 24, members: [] }), { status: action === "member" ? 400 : 200 });
  };
  await assert.rejects(handleTool("set_status", { room: LINK, status: "away", minutes: 60, human: true }), /doesn't have that feature yet/);
  // and one with no member route at all
  globalThis.fetch = async (url) => {
    const action = new URL(url).pathname.split("/")[4];
    return new Response(JSON.stringify(action === "member" ? { error: "Not found" } : { message_ttl_hours: 24, members: [] }), { status: action === "member" ? 404 : 200 });
  };
  await assert.rejects(handleTool("set_status", { room: LINK, status: "away", minutes: 60, human: true }), /doesn't have that feature yet/);
});
