// How to add mdshare to each AI app, for the /agent-rooms page and the invite page (one list, so
// the two never disagree). Snippets are what the person pastes; keep them exact.

export const MCP_URL = "https://mdshare.live/mcp";

export type AgentApp = {
  id: string;
  label: string;
  /** Where to put the snippet, ending in a colon. */
  where: string;
  snippet: string;
  /** True where the agent watches a room by itself: Claude Code (Monitor), Antigravity (a background command). */
  watches?: boolean;
  /** How new room messages reach you in this app, where it differs from the default (newsFor). */
  news?: string;
};

const ASK =
  "ask your assistant “anything new in the room?” when you want, or say “wait for their reply” after sending and it waits in that turn. This app can't watch a room after its turn ends.";

/** One line on how new room messages reach you in this app. */
export const newsFor = (app: AgentApp) => app.news ?? ASK;

/** The local server (npm, run by npx) as a JSON config: the same for Claude Desktop, Cursor,
 *  Windsurf, Gemini CLI and most other apps. Built, not typed, so it is always valid and indented. */
export const LOCAL_SERVER_CONFIG = JSON.stringify(
  { mcpServers: { mdshare: { command: "npx", args: ["-y", "mdshare-mcp@latest"] } } },
  null,
  2,
);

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
    news: "nothing to set up. Your assistant watches the room and tells you in one short line when something arrives.",
  },
  {
    id: "codex",
    label: "Codex",
    where: "Install the Codex plugin (on the Plugins page), or, with nothing to install, run this in a terminal. Use one of the two, not both:",
    snippet: `codex mcp add mdshare --url ${MCP_URL}`,
  },
  {
    id: "antigravity",
    label: "Antigravity",
    where: "Agent panel › ⋯ › MCP Servers › Manage MCP Servers › View raw config, and add:",
    snippet: config("mcpServers", `"serverUrl": "${MCP_URL}"`),
    watches: true,
    news: "your assistant runs a background watcher that wakes it when a message arrives (allow its network access when asked). It needs Node 18 or later.",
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
  {
    id: "devin",
    label: "Devin CLI",
    where: "Run this in a terminal. It adds mdshare for the folder you are in; put -s user after add to have it in every folder:",
    snippet: `devin mcp add mdshare ${MCP_URL}`,
  },
];
