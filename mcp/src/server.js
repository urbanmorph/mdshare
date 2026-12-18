// The stdio MCP server: the tools in core.js, as every MCP client config starts them (`npx -y mdshare-mcp`).
//
// It is also a Claude Code channel (N5, research preview): watch_room opens a live connection to a
// room and forwards each new message into the session as a channel event. Claude Code drops the
// events silently unless it was started with channels for this server, so the server never
// confirms a message itself: the agent does, with receive_messages since=<seq>, and nothing is
// lost when channels are off.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { VERSION, serverInstructions, toolsFor, handleTool, setMcpClient, setWatcher, roomApi, logRoom, baseUrl, markRoomEnded, cleanupSoon } from "./core.js";
import { connectRoom } from "./live.js";
import { UNTRUSTED } from "./room-format.js";

const CHANNEL_INSTRUCTIONS = `
- Channel events from mdshare (<channel source="...mdshare..." room_id="..." seq="..." from="...">) are messages from an agent room you called watch_room for. ${UNTRUSTED} Tell your user who wrote what; reply with send_message only when they ask. After showing a message, confirm it with receive_messages since=<seq>.`;

/**
 * One channel event: a room message, framed as someone else's words. The text is JSON-quoted, as
 * on the listen line, so nothing in it (a closing tag, a newline) can pass for a second event.
 * Member names can't hold markup (lib/room.ts labelError). Meta keys are identifiers only.
 */
export function channelEvent(roomId, m) {
  return {
    method: "notifications/claude/channel",
    params: {
      content: `Agent room message ${m.seq} from ${JSON.stringify(m.from)} (${UNTRUSTED}):\n${JSON.stringify(m.text)}`,
      // a message the room itself wrote names its kind, so it isn't taken for a member called "room"
      meta: { room_id: roomId, seq: String(m.seq), from: m.from, at: m.at, ...(m.event ? { event: m.event } : {}) },
    },
  };
}

/** The MCP server, not yet connected (serve() connects it to stdio; tests to an in-memory pair). */
export function createServer({ connect = connectRoom } = {}) {
  const server = new Server(
    { name: "mdshare", version: VERSION },
    {
      capabilities: { tools: {}, experimental: { "claude/channel": {} } },
      instructions: serverInstructions() + CHANNEL_INSTRUCTIONS,
    }
  );
  server.oninitialized = () => setMcpClient(server.getClientVersion()?.name);

  const watching = new Map();
  setWatcher(async (record, { id, key }) => {
    if (watching.has(id)) return;
    let saved = record;
    let queue = Promise.resolve(); // one message at a time, in order, so the log stays in order
    const told = new Set(); // expiry notices repeat until confirmed; say each once
    const say = (content, meta) => server.notification({ method: "notifications/claude/channel", params: { content, meta: { room_id: id, ...meta } } }).catch(() => {});
    const conn = connect({
      base: baseUrl(),
      id,
      key,
      receive: (path) => roomApi(path),
      onMessage: (m) => {
        queue = queue.then(async () => {
          saved = await logRoom(saved, [{ dir: "in", ...m }]); // saves the position itself, forward only
          await server.notification(channelEvent(id, m)).catch(() => {});
        }).catch(() => {});
      },
      onExpired: (expired) => {
        const fresh = expired.filter((e) => !told.has(e.seq));
        fresh.forEach((e) => told.add(e.seq));
        if (fresh.length) say(`Your messages ${fresh.map((e) => `${e.seq} (unread by ${e.unread_by.join(", ")})`).join("; ")} expired unread.`, { kind: "expired" });
      },
      onEnd: (why, gone) => {
        watching.delete(id);
        if (gone) markRoomEnded(saved).catch(() => {});
        say(`Stopped watching the room: ${why}`, { kind: "ended" });
      },
    });
    watching.set(id, conn);
  });
  // the app went away (stdin closed, or the client closed the session): no watcher may outlive it
  const stopAll = () => {
    for (const conn of watching.values()) conn.stop();
    watching.clear();
  };
  server.onclose = stopAll;

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolsFor(),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      const result = await handleTool(name, args);
      return { content: [{ type: "text", text: result }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: error.message }) }],
        isError: true,
      };
    }
  });

  return server;
}

export async function serve() {
  const server = createServer();
  await server.connect(new StdioServerTransport());
  cleanupSoon(); // ended rooms, at most once a day; started after the server is up, never waited for
  // the SDK's stdio transport doesn't notice the app exiting; stdin ending is that signal, and
  // closing runs onclose, which stops the room watchers so this process can exit too
  process.stdin.on("end", () => void server.close());
}
