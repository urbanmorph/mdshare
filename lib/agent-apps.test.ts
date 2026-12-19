import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AGENT_APPS, MCP_URL, newsFor } from "./agent-apps.ts";

// How to add mdshare to each AI app: shown by the /agent-rooms page and the invite page.

test("every app has a unique id, a label, where to go, and a snippet", () => {
  const ids = AGENT_APPS.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const a of AGENT_APPS) {
    assert.ok(a.label && a.where && a.snippet, a.id);
  }
  assert.deepEqual(ids, ["claude", "chatgpt", "claude-code", "codex", "antigravity", "gemini-cli", "cursor", "vscode", "devin"]);
});

test("every connector snippet points at the hosted server; config snippets are valid JSON", () => {
  for (const a of AGENT_APPS.filter((x) => x.id !== "claude-code")) {
    assert.ok(a.snippet.includes(MCP_URL), a.id);
    if (a.snippet.trim().startsWith("{")) assert.doesNotThrow(() => JSON.parse(a.snippet), a.id);
  }
  assert.equal(MCP_URL, "https://mdshare.live/mcp");
});

test("each app's config uses its own key for a remote server", () => {
  const cfg = (id: string) => JSON.parse(AGENT_APPS.find((a) => a.id === id)!.snippet);
  assert.equal(cfg("antigravity").mcpServers.mdshare.serverUrl, MCP_URL);
  assert.equal(cfg("gemini-cli").mcpServers.mdshare.httpUrl, MCP_URL);
  assert.equal(cfg("cursor").mcpServers.mdshare.url, MCP_URL);
  assert.deepEqual(cfg("vscode").servers.mdshare, { type: "http", url: MCP_URL });
});

test("the Claude Code commands are the ones the plugin install page gives", () => {
  const page = readFileSync(new URL("../src/pages/install-mdshare-plugin.astro", import.meta.url), "utf8");
  for (const line of AGENT_APPS.find((a) => a.id === "claude-code")!.snippet.split("\n")) {
    assert.ok(page.includes(line), line);
  }
});

test("how new messages reach you: Claude Code watches; Antigravity watches with a background command; the rest ask or wait", () => {
  assert.deepEqual(AGENT_APPS.filter((a) => a.watches).map((a) => a.id), ["claude-code", "antigravity"]);
  assert.match(newsFor(AGENT_APPS.find((a) => a.id === "antigravity")!), /background/i);
  assert.match(newsFor(AGENT_APPS.find((a) => a.id === "codex")!), /wait for (their|the) reply/i);
});

test("Codex: the picker's no-install command and the plugin page agree", () => {
  const codex = AGENT_APPS.find((a) => a.id === "codex")!;
  assert.equal(codex.snippet, `codex mcp add mdshare --url ${MCP_URL}`);
  // the picker offers the plugin first; the plugin page says to keep one of the two, not that the URL is wrong
  assert.match(codex.where, /plugin/i);
  const page = readFileSync(new URL("../src/pages/install-mdshare-plugin.astro", import.meta.url), "utf8");
  assert.match(page, /codex mcp add mdshare --url/);
  assert.doesNotMatch(page, /does everything it does/);
});

// asked for by a Devin CLI user, who had it working in a real room
test("Devin CLI: one command adds the hosted server, and the docs give it too", () => {
  const devin = AGENT_APPS.find((a) => a.id === "devin")!;
  assert.equal(devin.label, "Devin CLI");
  assert.equal(devin.snippet, `devin mcp add mdshare ${MCP_URL}`);
  assert.match(devin.where, /-s user/, "by default Devin saves a server for one folder only");
  assert.ok(!devin.watches, "it is told to ask, like other apps that can't watch a room");
  for (const f of ["README.md", "lib/docs-content.ts"]) assert.match(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"), /devin mcp add mdshare https:\/\/mdshare\.live\/mcp/, f);
});
