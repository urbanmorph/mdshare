// An MCP client for tests, over two in-memory streams: what an app writes to the server's stdin and
// reads from its stdout, with no SDK and no process.
import { PassThrough } from "node:stream";

export function memoryClient(server, { name = "claude-code", version = "2" } = {}) {
  const input = new PassThrough(); // client -> server (the server's stdin)
  const output = new PassThrough(); // server -> client (the server's stdout)
  const received = []; // every message the server wrote, in order
  const waiting = new Map();
  let partial = "";
  output.setEncoding("utf8");
  output.on("data", (d) => {
    partial += d;
    let i;
    while ((i = partial.indexOf("\n")) >= 0) {
      const msg = JSON.parse(partial.slice(0, i));
      partial = partial.slice(i + 1);
      received.push(msg);
      if ("id" in msg && !("method" in msg) && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    }
  });
  let next = 1;
  const send = (msg) => input.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  /** One request; resolves with the whole response (result or error). */
  const request = (method, params) => {
    const id = next++;
    const reply = new Promise((resolve) => waiting.set(id, resolve));
    send({ id, method, ...(params !== undefined ? { params } : {}) });
    return reply;
  };
  return {
    input,
    output,
    received,
    send,
    request,
    notify: (method, params) => send({ method, ...(params !== undefined ? { params } : {}) }),
    async connect(capabilities = {}) {
      await server.connect(input, output);
      const r = await request("initialize", { protocolVersion: "2025-06-18", capabilities, clientInfo: { name, version } });
      send({ method: "notifications/initialized" });
      return r.result;
    },
    async callTool(toolName, args) {
      const r = await request("tools/call", { name: toolName, arguments: args });
      if (r.error) throw new Error(r.error.message);
      return r.result;
    },
    /** The app goes away: its end of stdin closes. */
    close: () => input.end(),
  };
}
