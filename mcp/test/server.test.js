// The stdio server as an MCP client sees it (over the SDK's in-memory transport).
// R7: human: true is the user's word, not the agent's. When the app can ask the user (MCP
// elicitation), the server asks before sending; when it can't, the answer says so.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "../src/server.js";

const ROOM = "Rm3_dE-9xZ";
const KEY = `mbr_${"m".repeat(32)}`;
const LINK = `https://agents.mdshare.live/r/${ROOM}?key=${KEY}`;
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

async function connect({ elicitation, answer, caps, delayMs = 0, timeoutMs } = {}) {
  const client = new Client({ name: "test-client", version: "1" }, { capabilities: caps ?? (elicitation ? { elicitation: {} } : {}) });
  const asked = [];
  if (elicitation) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      asked.push(req.params.message);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return answer;
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ approvalTimeoutMs: timeoutMs }).connect(a);
  await client.connect(b);
  const send = async (args) => {
    const r = await client.callTool({ name: "send_message", arguments: { room: LINK, text: "Use 500/min", ...args } });
    return { isError: r.isError, data: JSON.parse(r.content[0].text) };
  };
  return { send, asked };
}

test("human: true is confirmed with the user when the app can ask", async () => {
  const { send, asked } = await connect({ elicitation: true, answer: { action: "accept", content: { approve: true } } });
  const r = await send({ human: true });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /Use 500\/min/);
  assert.match(asked[0], /room Rm3_dE-9xZ/, "the user sees where it goes");
  assert.match(asked[0], /everyone else in the room/);
  assert.deepEqual(sends, [{ text: "Use 500/min", human: true }]);
  assert.match(r.data.human, /approved by your user/i);
});

test("if the user doesn't approve, nothing is sent", async () => {
  for (const answer of [{ action: "decline" }, { action: "cancel" }, { action: "accept", content: { approve: false } }]) {
    sends = [];
    const { send } = await connect({ elicitation: true, answer });
    const r = await send({ human: true });
    assert.equal(r.isError, true);
    assert.match(r.data.error, /didn't approve/);
    assert.deepEqual(sends, [], JSON.stringify(answer));
  }
});

test("an app that can't ask: sent on the agent's word, and the answer says so", async () => {
  const { send, asked } = await connect();
  const r = await send({ human: true });
  assert.deepEqual(asked, []);
  assert.deepEqual(sends, [{ text: "Use 500/min", human: true }]);
  assert.match(r.data.human, /can't ask your user/i);
});

test("no human flag: no question", async () => {
  const { send, asked } = await connect({ elicitation: true, answer: { action: "accept", content: { approve: true } } });
  const r = await send({});
  assert.deepEqual(asked, []);
  assert.equal(r.data.human, undefined);
});

test("the server declares the channel capability", async () => {
  const client = new Client({ name: "claude-code", version: "2" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  await client.connect(b);
  assert.deepEqual(client.getServerCapabilities().experimental, { "claude/channel": {} });
});

test("the prompt names the recipients when the message goes only to some", async () => {
  const { send, asked } = await connect({ elicitation: true, answer: { action: "accept", content: { approve: true } } });
  await send({ human: true, to: ["Ravi", "Asha"] });
  assert.match(asked[0], /to Ravi, Asha/);
});

test("an app that can only open URLs, not show a form, gets the can't-ask path", async () => {
  const { send, asked } = await connect({ caps: { elicitation: { url: {} } } });
  const r = await send({ human: true });
  assert.equal(r.isError, undefined);
  assert.deepEqual(asked, []);
  assert.match(r.data.human, /can't ask your user/i);
});

test("no answer in time: nothing is sent, and the agent is told plainly", async () => {
  const { send } = await connect({ elicitation: true, answer: { action: "accept", content: { approve: true } }, delayMs: 300, timeoutMs: 100 });
  const r = await send({ human: true });
  assert.equal(r.isError, true);
  assert.match(r.data.error, /didn't answer/);
  assert.deepEqual(sends, []);
});
