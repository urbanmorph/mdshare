// The stdio server as an MCP client sees it (over two in-memory streams: test-support/wire/memory.js).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.js";
import { memoryClient } from "../test-support/wire/memory.js";

const LINK = `https://agents.mdshare.live/r/Rm3_dE-9xZ?key=mbr_${"m".repeat(32)}`;
let sends;

beforeEach(async () => {
  process.env.HOME = await mkdtemp(join(tmpdir(), "mdshare-server-"));
  process.env.MDSHARE_ROOM_LOG = "0";
  sends = [];
  globalThis.fetch = async (url, init = {}) => {
    if (new URL(url).pathname.endsWith("/send")) sends.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ seq: 1, to: ["Ravi"], members: [{ label: "Sathya", state: "live", last_seen: null, you: true }], summary: "queued for Ravi" }), { status: 201 });
  };
});

async function connect(capabilities = {}, server = createServer()) {
  const client = memoryClient(server, { name: "claude-code", version: "2" });
  const init = await client.connect(capabilities);
  // a request from the server (an elicitation form would be one): any message with both id and method
  return { client, init, asked: () => client.received.filter((m) => "method" in m && "id" in m).map((m) => m.params?.message) };
}

test("send_message never pops up a form: the app's own tool approval is the check", async () => {
  const { client, asked } = await connect({ elicitation: {} });
  const r = await client.callTool("send_message", { room: LINK, text: "Use 500/min", human: true });
  assert.equal(r.isError, undefined);
  assert.deepEqual(asked(), []);
  assert.deepEqual(sends, [{ text: "Use 500/min", human: true }]);
});

test("the server declares the channel capability", async () => {
  const { init } = await connect();
  assert.deepEqual(init.capabilities.experimental, { "claude/channel": {} });
});

test("when the app disconnects, the server stops every room watcher (no orphaned connections)", async () => {
  const stopped = [];
  let onStop;
  const stoppedOnce = new Promise((res) => (onStop = res));
  globalThis.fetch = async () => new Response(JSON.stringify({ message_ttl_hours: 1, members: [{ label: "Sathya", you: true }] }), { status: 200 });
  const { client } = await connect({}, createServer({ connect: (o) => ({ stop: () => (stopped.push(o.id), onStop()), ack() {} }) }));
  const r = await client.callTool("watch_room", { room: LINK });
  assert.equal(r.isError, undefined, r.content?.[0]?.text);
  await client.close();
  await stoppedOnce;
  assert.deepEqual(stopped, ["Rm3_dE-9xZ"]);
});

test("a watched room whose connection ends because it is gone is marked ended in the saved rooms", async () => {
  const { readFile } = await import("node:fs/promises");
  globalThis.fetch = async () => new Response(JSON.stringify({ message_ttl_hours: 1, members: [{ label: "Sathya", you: true }] }), { status: 200 });
  const conns = [];
  const { client } = await connect({}, createServer({ connect: (o) => (conns.push(o), { stop() {}, ack() {} }) }));
  await client.callTool("watch_room", { room: LINK });
  const rooms = async () => JSON.parse(await readFile(join(process.env.HOME, ".mdshare-mcp", "rooms.json"), "utf-8"));
  conns[0].onEnd("Replaced by a newer connection", false);
  await new Promise((res) => setTimeout(res, 20)); // a bounded wait for what must NOT happen: no mark is written
  assert.equal((await rooms())[0].ended_at, undefined);
  await client.callTool("watch_room", { room: LINK });
  conns[1].onEnd("Not found", true);
  // the mark is written after onEnd returns: wait for it (a fixed wait was too short under a full test run)
  for (let i = 0; i < 100 && !(await rooms())[0].ended_at; i++) await new Promise((res) => setTimeout(res, 20));
  assert.ok((await rooms())[0].ended_at);
  await client.close();
});
