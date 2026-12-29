// Which app a call to an agent room came from (lib/room.ts), in a few fixed groups, so no free text
// is stored. Pure functions and data: no waiting and no room state, so lib/room.ts can call them.

/** The app groups room calls are counted under (clientOf), one room_calls_<name> stat each. */
export const CLIENTS = [
  "claude", "claude_code", "chatgpt", "codex", "cursor", "vscode", "antigravity", "gemini",
  "windsurf", "copilot", "cline", "zed", "goose", "opencode", "crush", "amp", "amazon_q", "devin", "omp",
  // not AI apps: mdshare's own command line, someone's own program calling the room's address, and anything else
  "cli", "direct", "other",
] as const;
export type Client = (typeof CLIENTS)[number];
export const APP_NAMES: Record<Client, string> = {
  claude: "Claude",
  claude_code: "Claude Code",
  chatgpt: "ChatGPT",
  codex: "Codex",
  cursor: "Cursor",
  vscode: "VS Code",
  antigravity: "Antigravity",
  gemini: "Gemini",
  windsurf: "Windsurf",
  devin: "Devin",
  cli: "the mdshare command line",
  direct: "a program of their own",
  copilot: "GitHub Copilot",
  cline: "Cline",
  zed: "Zed",
  goose: "Goose",
  opencode: "opencode",
  crush: "Crush",
  amp: "Amp",
  amazon_q: "Amazon Q",
  omp: "omp",
  other: "another app",
};
/** `limits`: one app for "one app per link": the claude.ai connector inside Claude Code reports itself as Claude. */
export const CLAUDE_APPS: ReadonlySet<string> = new Set(["claude", "claude_code"]);

/** Which app a request came from, by its user agent or the name it reports (clientInfo), in a few fixed
 *  groups, so no free text is stored. Names: github.com/apify/mcp-client-capabilities, and our own tests.
 *  Each group's own name maps back to it: the hosted server passes the group on to the room API. */
/** Callers that name no AI app: the one-app rule never refuses them, and they never mark a link as in use. */
export const UNNAMED: ReadonlySet<Client> = new Set<Client>(["other", "cli", "direct"]);

/**
 * How a call to a room came, for the usage counts: through an AI app (its group, clientOf), through
 * mdshare's command line, or directly from someone's own program. `named` is the x-room-client header,
 * which only mdshare's own software sends: the package passes on the name the AI app announced, its
 * command line names itself, and the hosted server passes the group it worked out. A call with neither
 * that header nor the package's user agent is someone's own program, whatever its user agent says: a name
 * a user chose is never taken for an app.
 */
export function callerOf(named: string | null, userAgent: string | null): Client {
  if (named === null && !/^mdshare-/i.test(userAgent ?? "")) return "direct";
  return clientOf(`${named ?? ""} ${userAgent ?? ""}`);
}

export function clientOf(userAgent: string | null): Client {
  const ua = (userAgent ?? "").toLowerCase();
  // first: Claude Desktop also starts the package as "local-agent-mode-<server name>", and the user chose
  // that server name, so no app is read from the rest of it
  if (/(^|[\s(])local-agent-mode-/.test(ua)) return "claude";
  if (ua.includes("mdshare-cli")) return "cli"; // mdshare's own command line, with no AI app
  // the two groups that aren't apps, when the group's own name comes first (the hosted server passes a
  // group on by name, ahead of its user agent); never as a word inside a longer name, such as "Devin-CLI"
  const first = /^\s*(cli|direct)(\s|$)/.exec(ua)?.[1];
  if (first) return first as Client;
  const word = (w: string) => new RegExp(`(^|[^a-z0-9])${w}($|[^a-z0-9])`).test(ua); // for short names
  // before the editors: Devin's user agent is "Devin-CLI/<version> (<ide>)", and the ide can name another app
  if (ua.includes("devin")) return "devin";
  if (ua.includes("codex")) return "codex";
  if (ua.includes("chatgpt") || ua.includes("openai")) return "chatgpt";
  if (ua.includes("cursor")) return "cursor"; // before vscode: Cursor's own name can say "cursor-vscode"
  if (ua.includes("windsurf")) return "windsurf"; // before vscode: it's built on VS Code too
  if (word("cline") || ua.includes("roo-code") || ua.includes("kilo-code")) return "cline"; // Cline and its forks
  if (ua.includes("visual studio code") || ua.includes("vscode")) return "vscode"; // Copilot in VS Code too
  if (ua.includes("copilot")) return "copilot"; // in JetBrains, Xcode and the command line
  if (ua.includes("antigravity")) return "antigravity"; // before gemini: Antigravity runs Gemini models
  if (ua.includes("gemini")) return "gemini";
  if (ua.includes("claude-code") || ua.includes("claude code") || ua.includes("claude_code")) return "claude_code"; // the CLI, apart from claude.ai and Desktop
  if (ua.includes("claude") || ua.includes("anthropic")) return "claude";
  if (ua.includes("opencode")) return "opencode";
  if (ua.includes("q-dev-cli") || ua.includes("amazon_q") || ua.includes("amazon q")) return "amazon_q";
  if (word("zed")) return "zed";
  if (word("goose")) return "goose";
  if (word("crush")) return "crush";
  if (word("amp")) return "amp";
  if (word("omp")) return "omp"; // oh-my-pi (omp.sh): "omp-coding-agent", or "omp/<version>"
  return "other";
}
