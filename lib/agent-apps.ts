// How to add mdshare to each AI app, for the /agent-rooms page and the invite page (one list, so
// the two never disagree). Snippets are what the person pastes; keep them exact.

export const MCP_URL = "https://mdshare.live/mcp";

export type AgentApp = {
  id: string;
  label: string;
  /** Where to put the snippet, ending in a colon. */
  where: string;
  snippet: string;
  /** True only where the agent watches a room by itself (Claude Code's quiet watcher). */
  watches?: boolean;
};

/** A JSON config with mdshare as its one server (written out, so what's shown is what's pasted). */
const config = (root: string, server: string) => `{\n  "${root}": {\n    "mdshare": { ${server} }\n  }\n}`;

export const AGENT_APPS: AgentApp[] = [
  { id: "claude", label: "Claude", where: "claude.ai or Claude Desktop: Settings › Connectors › Add custom connector, then paste:", snippet: MCP_URL },
  { id: "chatgpt", label: "ChatGPT", where: "Settings › Apps › Create, with no authentication, then paste:", snippet: MCP_URL },
  {
    id: "claude-code",
    label: "Claude Code",
    where: "In Claude Code, run these two commands:",
    snippet: "/plugin marketplace add urbanmorph/mdshare\n/plugin install mdshare@urbanmorph",
    watches: true,
  },
  { id: "codex", label: "Codex", where: "In a terminal, run:", snippet: `codex mcp add mdshare --url ${MCP_URL}` },
  {
    id: "antigravity",
    label: "Antigravity",
    where: "Agent panel › ⋯ › MCP Servers › Manage MCP Servers › View raw config, and add:",
    snippet: config("mcpServers", `"serverUrl": "${MCP_URL}"`),
  },
  {
    id: "gemini-cli",
    label: "Gemini CLI",
    where: "Add this to ~/.gemini/settings.json, restart, and run /mcp to check:",
    snippet: config("mcpServers", `"httpUrl": "${MCP_URL}"`),
  },
  { id: "cursor", label: "Cursor", where: "Add this to ~/.cursor/mcp.json (or Settings › MCP › Add new server):", snippet: config("mcpServers", `"url": "${MCP_URL}"`) },
  {
    id: "vscode",
    label: "VS Code",
    where: "Add this to .vscode/mcp.json (or Command Palette › MCP: Add Server › HTTP):",
    snippet: config("servers", `"type": "http", "url": "${MCP_URL}"`),
  },
];
