// The hosted MCP server (lib/hosted-mcp.ts) reports the same version as the npm package. The
// Worker can't import mcp/src/core.js (it uses node:fs), so the version is read from its source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MCP_VERSION } from "./version.ts";

test("MCP_VERSION equals VERSION in mcp/src/core.js", () => {
  const core = readFileSync(new URL("../mcp/src/core.js", import.meta.url), "utf8");
  assert.equal(MCP_VERSION, core.match(/export const VERSION = "([^"]+)"/)?.[1]);
});

test("the Claude Code plugin pins one version of the npm package: .mcp.json, its package.json and its lockfile", () => {
  // the plugin directory wants the launched package under dependencies at the exact version the launcher
  // runs, with a lockfile beside it (supporting-docs: plugin-findings-rules); all three move with a release
  const read = (p: string) => JSON.parse(readFileSync(new URL(`../plugins/claude-code/${p}`, import.meta.url), "utf8"));
  const pin = `mdshare-mcp@${MCP_VERSION}`;
  assert.deepEqual(read(".mcp.json").mcpServers.mdshare.args, ["-y", pin]);
  const pkg = read("package.json");
  assert.deepEqual(pkg.dependencies, { "mdshare-mcp": MCP_VERSION });
  assert.equal(pkg.version, read(".claude-plugin/plugin.json").version);
  const lock = read("package-lock.json");
  assert.deepEqual(lock.packages[""].dependencies, { "mdshare-mcp": MCP_VERSION });
  assert.equal(lock.packages["node_modules/mdshare-mcp"].version, MCP_VERSION);
});
