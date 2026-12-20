// The reference client against the server: @modelcontextprotocol/sdk's own Client and StdioClientTransport
// (a devDependency only) start `node index.js` and use it as an app would, at the newest protocol
// version the client asks for and at the oldest one it accepts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { VERSION } from "../src/core.js";

const INDEX = fileURLToPath(new URL("../index.js", import.meta.url));
const OLDEST = SUPPORTED_PROTOCOL_VERSIONS.at(-1);

async function start(version) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [INDEX],
    // nothing may reach a real mdshare: these tools need none, and nothing listens on port 9
    env: { HOME: await mkdtemp(join(tmpdir(), "mdshare-sdk-client-")), PATH: process.env.PATH, MDSHARE_URL: "http://127.0.0.1:9" },
    stderr: "pipe",
  });
  const seen = [];
  // the client always asks for its latest version; ask for another one by rewriting that request
  const send = transport.send.bind(transport);
  transport.send = (m, o) => send(m.method === "initialize" ? { ...m, params: { ...m.params, protocolVersion: version } } : m, o);
  const begin = transport.start.bind(transport);
  transport.start = () => {
    const on = transport.onmessage;
    transport.onmessage = (m, e) => (seen.push(m), on?.(m, e));
    return begin();
  };
  const client = new Client({ name: "sdk-reference-client", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport, seen };
}

for (const version of [LATEST_PROTOCOL_VERSION, OLDEST]) {
  test(`the SDK's Client and StdioClientTransport work with the server (protocol ${version})`, async () => {
    const { client, transport, seen } = await start(version);
    assert.equal(seen[0].result.protocolVersion, version);
    assert.deepEqual(client.getServerVersion(), { name: "mdshare", version: VERSION });
    assert.deepEqual(client.getServerCapabilities(), { tools: {}, experimental: { "claude/channel": {} } });
    assert.match(client.getInstructions(), /^mdshare MCP server\. Conventions that apply to every tool:/);

    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === "upload_markdown") && tools.some((t) => t.name === "watch_room"));

    const ok = await client.callTool({ name: "list_my_documents", arguments: {} });
    assert.equal(ok.isError, undefined);
    assert.deepEqual(JSON.parse(ok.content[0].text), { documents: [], count: 0 });

    const failed = await client.callTool({ name: "upload_markdown", arguments: {} });
    assert.equal(failed.isError, true);
    assert.deepEqual(JSON.parse(failed.content[0].text), { error: "Must provide either file_path or content" });

    assert.deepEqual(await client.ping(), {});

    const pid = transport.pid;
    await client.close();
    // closing ends the server's stdin: the process is gone
    for (let i = 0; i < 100; i++) {
      try { process.kill(pid, 0); } catch { return; }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail("the server process kept running after the client closed");
  });
}
