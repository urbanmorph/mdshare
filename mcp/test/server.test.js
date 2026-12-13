// The stdio server as an MCP client sees it (over the SDK's in-memory transport).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "../src/server.js";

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

async function connect(capabilities = {}) {
  const client = new Client({ name: "claude-code", version: "2" }, { capabilities });
  const asked = [];
  if (capabilities.elicitation) client.setRequestHandler(ElicitRequestSchema, async (req) => (asked.push(req.params.message), { action: "accept" }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  await client.connect(b);
  return { client, asked };
}

test("send_message never pops up a form: the app's own tool approval is the check", async () => {
  const { client, asked } = await connect({ elicitation: {} });
  const r = await client.callTool({ name: "send_message", arguments: { room: LINK, text: "Use 500/min", human: true } });
  assert.equal(r.isError, undefined);
  assert.deepEqual(asked, []);
  assert.deepEqual(sends, [{ text: "Use 500/min", human: true }]);
});

test("the server declares the channel capability", async () => {
  const { client } = await connect();
  assert.deepEqual(client.getServerCapabilities().experimental, { "claude/channel": {} });
});
