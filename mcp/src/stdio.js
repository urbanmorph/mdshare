// MCP over stdio, with Node's built-ins only: newline-delimited JSON-RPC 2.0 on stdin and stdout.
//
// It does what @modelcontextprotocol/sdk 1.32.2 (Server + StdioServerTransport) did for this server,
// byte for byte where an app can see it: the same answers, key order, error codes and silences
// (test/wire.test.js runs both as processes and compares them). Where it differs on purpose:
// no 10 MB cap on a line, short error messages instead of zod's, a broken stdout closes the
// server instead of crashing it, and an app that sends notifications/initialized without waiting
// for the initialize answer is named (the SDK ran oninitialized first and lost the name).

/** The protocol versions this server answers to: SUPPORTED_PROTOCOL_VERSIONS of @modelcontextprotocol/sdk 1.32.2. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
/** A client that asks for any other version gets this one, as the SDK answered. */
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

// ---------- lines ----------

/**
 * Bytes to lines: keeps the pieces of an unfinished line in a list and joins them once, at its
 * newline, so a long line costs one copy, and decodes only whole lines, so a character split across
 * chunks stays whole. A CR before the newline is dropped. A last line without a newline is never a
 * line (the SDK dropped it too). No length limit: a 10 MB document can arrive in one line.
 */
export function lineReader(onLine) {
  let pieces = [];
  return (chunk) => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    let start = 0;
    let end;
    while ((end = bytes.indexOf(10, start)) !== -1) {
      const piece = bytes.subarray(start, end);
      const line = pieces.length ? Buffer.concat([...pieces, piece]) : piece;
      pieces = [];
      start = end + 1;
      onLine(line.toString("utf8").replace(/\r$/, ""));
    }
    if (start < bytes.length) pieces.push(bytes.subarray(start));
  };
}

/**
 * Messages to lines on a stream: one JSON object and "\n" per write, in the order sent. When the
 * stream asks to wait (write returns false), later messages wait for "drain", so they stay whole
 * and in order. An error on the stream (the app closed its end: EPIPE) refuses this message and
 * every later one; it is never thrown.
 */
export function lineWriter(output) {
  const queue = []; // [text, resolve, reject], not yet handed to the stream
  let draining = null; // resolves the message the stream is still taking in
  let broken = null;
  const flush = () => {
    while (!draining && !broken && queue.length) {
      const [text, resolve, reject] = queue.shift();
      if (output.write(text)) resolve();
      else draining = [resolve, reject];
    }
  };
  output.on("drain", () => {
    const [resolve] = draining ?? [];
    draining = null;
    resolve?.();
    flush();
  });
  output.on("error", (err) => {
    broken ??= err;
    const [, reject] = draining ?? [];
    draining = null;
    reject?.(broken);
    for (const [, , refuse] of queue.splice(0)) refuse(broken);
  });
  return {
    send: (message) => new Promise((resolve, reject) => {
      if (broken) return reject(broken);
      queue.push([JSON.stringify(message) + "\n", resolve, reject]);
      flush();
    }),
  };
}

// ---------- JSON-RPC messages, as the SDK's schemas accepted them ----------

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isId = (v) => typeof v === "string" || Number.isSafeInteger(v);
const only = (msg, keys) => Object.keys(msg).every((k) => keys.includes(k));
const RELATED_TASK = "io.modelcontextprotocol/related-task";

function validMeta(meta) {
  if (meta === undefined) return true;
  if (!isObject(meta)) return false;
  const task = meta[RELATED_TASK];
  return (meta.progressToken === undefined || isId(meta.progressToken)) && (task === undefined || (isObject(task) && typeof task.taskId === "string"));
}
const validParams = (p) => p === undefined || (isObject(p) && validMeta(p._meta));

/** "request", "notification", or null for anything else (a response, a batch, a malformed message): the SDK let those pass in silence. */
function kind(msg) {
  if (!isObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !validParams(msg.params)) return null;
  if ("id" in msg) return isId(msg.id) && only(msg, ["jsonrpc", "id", "method", "params"]) ? "request" : null;
  return only(msg, ["jsonrpc", "method", "params"]) ? "notification" : null;
}

/** A params error: -32603, the code the SDK gave its schema errors (with zod's long text; ours is short). */
const invalid = (what) => Object.assign(new Error(`Invalid params: ${what}`), { code: INTERNAL_ERROR });
const isTask = (t) => isObject(t) && (t.ttl === undefined || typeof t.ttl === "number");

function checkInitialize(p) {
  if (!isObject(p)) throw invalid("params must be an object");
  if (typeof p.protocolVersion !== "string") throw invalid("params.protocolVersion must be a string");
  if (!isObject(p.capabilities)) throw invalid("params.capabilities must be an object");
  if (!isObject(p.clientInfo)) throw invalid("params.clientInfo must be an object");
  if (typeof p.clientInfo.name !== "string" || typeof p.clientInfo.version !== "string") throw invalid("params.clientInfo needs name and version strings");
}
function checkToolsList(p) {
  if (p?.cursor !== undefined && typeof p.cursor !== "string") throw invalid("params.cursor must be a string");
}
function checkToolsCall(p) {
  if (!isObject(p)) throw invalid("params must be an object");
  if (typeof p.name !== "string") throw invalid("params.name must be a string");
  if (p.arguments !== undefined && !isObject(p.arguments)) throw invalid("params.arguments must be an object");
  if (p.task !== undefined && !isTask(p.task)) throw invalid("params.task must be an object");
}

// ---------- the server ----------

/**
 * An MCP server with tools, not yet connected. connect(input, output) attaches it to two streams
 * (process.stdin and process.stdout, or two in-memory streams in a test).
 *
 * @param {object} o
 * @param {{name: string, version: string}} o.info     serverInfo
 * @param {object} o.capabilities
 * @param {string} [o.instructions]
 * @param {() => Promise<object>} o.listTools          the tools/list result
 * @param {(name: string, args: object|undefined) => Promise<object>} o.callTool  a tools/call result
 */
export function mcpServer({ info, capabilities, instructions, listTools, callTool }) {
  let input = null;
  let send = null; // the line writer while connected
  const running = new Map(); // request id -> its latest request, for notifications/cancelled
  const inFlight = new Set(); // every request not yet answered, for close (two may share an id)
  const onData = (chunk) => read(chunk);
  // close() rejects only if onclose throws: that must not become an unhandled rejection
  const closeQuietly = () => server.close().catch(() => {});
  const onEnd = closeQuietly;
  const onInputError = () => {}; // the SDK ignored errors on stdin; stdin ending is what closes
  let read = null;
  let initializing = null; // the latest initialize request's handler step, for oninitialized

  // Each handler checks its params at once (a throw is the error answer) and returns a promise of the result.
  const handlers = new Map([
    ["initialize", (p) => {
      checkInitialize(p);
      server.clientInfo = p.clientInfo;
      return Promise.resolve({
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : LATEST_PROTOCOL_VERSION,
        capabilities,
        serverInfo: info,
        ...(instructions ? { instructions } : {}),
      });
    }],
    ["ping", () => Promise.resolve({})],
    ["tools/list", (p) => (checkToolsList(p), Promise.resolve(listTools()))],
    ["tools/call", (p) => {
      checkToolsCall(p);
      return Promise.resolve(callTool(p.name, p.arguments)).then((result) => {
        // the SDK checked the result before sending it; ours is always text, so this guards a mistake
        if (!Array.isArray(result?.content) || result.content.some((c) => c?.type !== "text" || typeof c.text !== "string")) {
          throw Object.assign(new Error("Invalid tools/call result"), { code: INVALID_PARAMS });
        }
        return result;
      });
    }],
  ]);

  function request(msg) {
    const handler = handlers.get(msg.method);
    if (!handler) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: METHOD_NOT_FOUND, message: "Method not found" } }).catch(() => {});
      return;
    }
    const entry = { cancelled: false };
    running.set(msg.id, entry);
    inFlight.add(entry);
    // The same steps, and so the same turns of the event loop, as the SDK: answers to requests in
    // one chunk come in the order they came then. Every step's failure ends in the catch below.
    const step = Promise.resolve()
      .then(() => {
        // the SDK refused task-augmented requests on every method: this server declares no tasks
        if (isObject(msg.params) && isTask(msg.params.task)) throw new Error(`Server does not support task creation (required for ${msg.method})`);
      })
      .then(() => handler(msg.params));
    if (msg.method === "initialize") initializing = step;
    void step
      .then(
        (result) => entry.cancelled ? undefined : send({ result, jsonrpc: "2.0", id: msg.id }),
        (error) => entry.cancelled ? undefined : send({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: Number.isSafeInteger(error?.code) ? error.code : INTERNAL_ERROR, message: error?.message ?? "Internal error", ...(error?.data !== undefined ? { data: error.data } : {}) },
        }),
      )
      .catch(() => {}) // stdout is gone: there is no one left to answer
      .finally(() => {
        inFlight.delete(entry);
        if (running.get(msg.id) === entry) running.delete(msg.id);
      });
  }

  function notification(msg) {
    if (msg.method === "notifications/initialized") {
      // after the latest initialize has taken its clientInfo, whether it succeeded or not; never after close
      const run = () => { if (send) server.oninitialized?.(); };
      void (initializing ?? Promise.resolve()).then(run, run).catch(() => {});
    } else if (msg.method === "notifications/cancelled") {
      const p = msg.params;
      const valid = isObject(p) && (p.requestId === undefined || isId(p.requestId)) && (p.reason === undefined || typeof p.reason === "string");
      // a falsy requestId (0, "") cancels nothing, as in the SDK
      if (valid && p.requestId) {
        const entry = running.get(p.requestId);
        if (entry) entry.cancelled = true;
      }
    }
    // every other notification (progress, roots changed, unknown ones) is ignored, as it was
  }

  function onLine(line) {
    if (!send) return; // closed while this chunk was being read
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // not JSON (or a blank line): the SDK dropped it without an answer
    }
    const k = kind(msg);
    if (k === "request") request(msg);
    else if (k === "notification") notification(msg);
  }

  const server = {
    /** The clientInfo of the latest initialize. */
    clientInfo: undefined,
    /**
     * Called once per notifications/initialized, after the latest initialize request has set
     * clientInfo, so an app that sends both without waiting for the answer is named too.
     */
    oninitialized: undefined,
    /** Called once when the connection closes (stdin ended, stdout broke, or close()). */
    onclose: undefined,

    async connect(inputStream, outputStream) {
      if (send) throw new Error("Already connected to a transport. Call close() before connecting to a new transport, or use a separate Protocol instance per connection.");
      input = inputStream;
      send = lineWriter(outputStream).send;
      read = lineReader(onLine);
      outputStream.on("error", closeQuietly);
      input.on("data", onData);
      input.on("error", onInputError);
      input.on("end", onEnd);
    },

    /** Sends a notification ({ method, params }); refused once the connection is closed. */
    notification(note) {
      if (!send) return Promise.reject(new Error("Not connected"));
      return send({ ...note, jsonrpc: "2.0" });
    },

    /** Stops reading, drops the answers still to come, and runs onclose. Safe to call twice. */
    async close() {
      if (!send) return;
      send = null;
      initializing = null;
      input.off("data", onData);
      input.off("error", onInputError);
      input.off("end", onEnd);
      if (input.listenerCount("data") === 0) input.pause();
      for (const entry of inFlight) entry.cancelled = true;
      inFlight.clear();
      running.clear();
      server.onclose?.();
    },
  };
  return server;
}
