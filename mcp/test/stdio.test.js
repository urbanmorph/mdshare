// The stdio MCP layer (src/stdio.js): lines in, JSON-RPC out, as @modelcontextprotocol/sdk 1.32.2 did it
// (the wire test, wire.test.js, compares the two as processes; these pin each rule on its own).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { lineReader, lineWriter, mcpServer, SUPPORTED_PROTOCOL_VERSIONS, LATEST_PROTOCOL_VERSION } from "../src/stdio.js";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// ---------- reading ----------

function collect() {
  const lines = [];
  return { lines, push: lineReader((l) => lines.push(l)) };
}

test("reader: two lines in one chunk are two lines; a line without its newline waits", () => {
  const r = collect();
  r.push(Buffer.from('{"a":1}\n{"b":2}\n{"c"'));
  assert.deepEqual(r.lines, ['{"a":1}', '{"b":2}']);
  r.push(Buffer.from(":3}\n"));
  assert.deepEqual(r.lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

test("reader: a character split across chunks arrives whole; CRLF is a line end, even split between CR and LF", () => {
  const r = collect();
  const bytes = Buffer.from('"é€😀"\r\n');
  for (const piece of [bytes.subarray(0, 2), bytes.subarray(2, 6), bytes.subarray(6, bytes.length - 1), bytes.subarray(bytes.length - 1)]) r.push(piece);
  assert.deepEqual(r.lines, ['"é€😀"']);
});

test("reader: blank lines come through as empty lines (the dispatcher ignores them); text chunks work too", () => {
  const r = collect();
  r.push("\n\r\nx\n");
  assert.deepEqual(r.lines, ["", "", "x"]);
});

test("reader: invalid UTF-8 becomes U+FFFD, as Buffer decoding does", () => {
  const r = collect();
  r.push(Buffer.concat([Buffer.from("a"), Buffer.from([0xff, 0xc3]), Buffer.from("b\n")]));
  assert.deepEqual(r.lines, ["a\uFFFD\uFFFDb"]);
});

test("reader: a 48 MB line in 8 KB chunks is joined once, not copied at every chunk", () => {
  const r = collect();
  const chunk = Buffer.alloc(8192, 0x61);
  const started = Date.now();
  for (let i = 0; i < 6144; i++) r.push(chunk);
  r.push(Buffer.from("\n"));
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].length, 8192 * 6144);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
});

// ---------- writing ----------

/** A stream that takes one write at a time, slowly, and remembers what it got. */
function slowStream({ delay = 2, failAfter = Infinity } = {}) {
  const got = [];
  let writes = 0;
  const s = new Writable({
    highWaterMark: 16,
    write(chunk, _enc, cb) {
      writes++;
      if (writes > failAfter) return setTimeout(() => cb(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })), delay);
      setTimeout(() => { got.push(String(chunk)); cb(); }, delay);
    },
  });
  return { s, got, writes: () => writes };
}

test("writer: one JSON object per line, in the order sent, whole, with backpressure", async () => {
  const { s, got } = slowStream();
  const calls = [];
  const write = s.write.bind(s);
  let blocked = false;
  s.write = (chunk) => {
    calls.push(blocked); // was a write made while the stream had asked us to wait?
    const ok = write(chunk);
    blocked = !ok;
    return ok;
  };
  s.on("drain", () => { blocked = false; });
  const send = lineWriter(s).send;
  const big = { result: { text: "x".repeat(100_000) }, jsonrpc: "2.0", id: 1 };
  await Promise.all([send(big), send({ method: "notifications/claude/channel", params: { content: "é" }, jsonrpc: "2.0" }), ...Array.from({ length: 20 }, (_, i) => send({ result: {}, jsonrpc: "2.0", id: i + 2 }))]);
  await tick(20);
  const text = got.join("");
  const lines = text.split("\n");
  assert.equal(lines.pop(), "");
  assert.deepEqual(lines.map((l) => JSON.parse(l).id ?? "note"), [1, "note", ...Array.from({ length: 20 }, (_, i) => i + 2)]);
  assert.equal(lines[0], JSON.stringify(big));
  assert.ok(!calls.includes(true), "never wrote while the stream was full");
});

test("writer: an error on the stream (EPIPE) rejects this send and every later one; nothing is thrown", async () => {
  const { s } = slowStream({ failAfter: 1 });
  const send = lineWriter(s).send;
  await send({ id: 1 });
  const second = send({ id: 2, pad: "x".repeat(100) }); // fails in the stream
  const third = send({ id: 3 }); // waits behind it, then is refused
  await assert.rejects(second, /EPIPE/);
  await assert.rejects(third, /EPIPE/);
  await assert.rejects(send({ id: 4 }), /EPIPE/);
});

// ---------- the dispatcher ----------

function makeServer(overrides = {}) {
  const calls = [];
  const server = mcpServer({
    info: { name: "mdshare", version: "9.9.9" },
    capabilities: { tools: {}, experimental: { "claude/channel": {} } },
    instructions: "Use it well.",
    listTools: async () => ({ tools: [{ name: "t", inputSchema: { type: "object" } }] }),
    callTool: async (name, args) => {
      calls.push([name, args]);
      if (name === "slow") await tick(Number(args.ms));
      return { content: [{ type: "text", text: `ran ${name}` }] };
    },
    ...overrides,
  });
  return { server, calls };
}

/** The server on two in-memory streams; lines are what it wrote, as raw text. */
async function session(server) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  lineReaderOn(output, (l) => lines.push(l));
  await server.connect(input, output);
  return { input, output, lines, write: (text) => input.write(text), json: (o) => input.write(JSON.stringify(o) + "\n") };
}
function lineReaderOn(stream, onLine) {
  const push = lineReader(onLine);
  stream.on("data", push);
}

test("initialize: the client's version if it is one of the SDK's, else the latest; result in the SDK's key order", async () => {
  assert.deepEqual(SUPPORTED_PROTOCOL_VERSIONS, ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"]);
  assert.equal(LATEST_PROTOCOL_VERSION, "2025-11-25");
  const { server } = makeServer();
  const s = await session(server);
  const asked = [...SUPPORTED_PROTOCOL_VERSIONS, "2099-01-01", "2023-01-01"];
  asked.forEach((v, i) => s.json({ jsonrpc: "2.0", id: i, method: "initialize", params: { protocolVersion: v, capabilities: {}, clientInfo: { name: "c", version: "1" } } }));
  await tick();
  assert.deepEqual(s.lines.map((l) => JSON.parse(l).result.protocolVersion), [...SUPPORTED_PROTOCOL_VERSIONS, "2025-11-25", "2025-11-25"]);
  assert.equal(s.lines[1], '{"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{},"experimental":{"claude/channel":{}}},"serverInfo":{"name":"mdshare","version":"9.9.9"},"instructions":"Use it well."},"jsonrpc":"2.0","id":1}');
});

test("initialize without the fields the spec requires is an error -32603, as the SDK answered", async () => {
  const { server } = makeServer();
  const s = await session(server);
  const bad = [undefined, {}, { protocolVersion: 1, capabilities: {}, clientInfo: { name: "c", version: "1" } }, { protocolVersion: "x", clientInfo: { name: "c", version: "1" } }, { protocolVersion: "x", capabilities: {}, clientInfo: { name: "c" } }, { protocolVersion: "x", capabilities: [], clientInfo: { name: "c", version: "1" } }];
  bad.forEach((params, i) => s.json({ jsonrpc: "2.0", id: i, method: "initialize", ...(params ? { params } : {}) }));
  await tick();
  assert.equal(s.lines.length, bad.length);
  for (const l of s.lines) {
    const m = JSON.parse(l);
    assert.deepEqual(Object.keys(m), ["jsonrpc", "id", "error"]);
    assert.equal(m.error.code, -32603);
    assert.match(m.error.message, /^Invalid params: /);
  }
});

test("the client's name counts from notifications/initialized, from its latest initialize", async () => {
  const { server } = makeServer();
  const seen = [];
  server.oninitialized = () => seen.push(server.clientInfo?.name);
  const s = await session(server);
  s.json({ jsonrpc: "2.0", method: "notifications/initialized" }); // before any initialize
  s.json({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } } });
  await tick();
  assert.deepEqual(seen, [undefined]);
  s.json({ jsonrpc: "2.0", method: "notifications/initialized" });
  await tick();
  s.json({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex", version: "1" } } });
  await tick();
  assert.deepEqual(seen, [undefined, "claude-code"]);
  s.json({ jsonrpc: "2.0", method: "notifications/initialized" });
  await tick();
  assert.deepEqual(seen, [undefined, "claude-code", "codex"]);
});

test("ping, tools/list and tools/call answer, before initialize too; responses keep the SDK's key order", async () => {
  const { server, calls } = makeServer();
  const s = await session(server);
  s.json({ jsonrpc: "2.0", id: 1, method: "ping" });
  s.json({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { cursor: "abc" } });
  s.json({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "t", arguments: { a: 1 } } });
  s.json({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "t" } });
  await tick();
  assert.deepEqual(s.lines, [
    '{"result":{},"jsonrpc":"2.0","id":1}',
    '{"result":{"tools":[{"name":"t","inputSchema":{"type":"object"}}]},"jsonrpc":"2.0","id":2}',
    '{"result":{"content":[{"type":"text","text":"ran t"}]},"jsonrpc":"2.0","id":3}',
    '{"result":{"content":[{"type":"text","text":"ran t"}]},"jsonrpc":"2.0","id":4}',
  ]);
  assert.deepEqual(calls, [["t", { a: 1 }], ["t", undefined]]);
});

test("bad params for tools/list and tools/call are -32603; params.task is refused as the SDK refused it", async () => {
  const { server, calls } = makeServer();
  const s = await session(server);
  const cases = [
    ["tools/list", { cursor: 5 }],
    ["tools/call", undefined],
    ["tools/call", { arguments: {} }],
    ["tools/call", { name: 5 }],
    ["tools/call", { name: "t", arguments: [1] }],
    ["tools/call", { name: "t", arguments: null }],
    ["tools/call", { name: "t", arguments: "x" }],
    ["tools/call", { name: "t", task: 5 }],
  ];
  cases.forEach(([method, params], i) => s.json({ jsonrpc: "2.0", id: i, method, ...(params !== undefined ? { params } : {}) }));
  s.json({ jsonrpc: "2.0", id: "t1", method: "tools/call", params: { name: "t", task: {} } });
  s.json({ jsonrpc: "2.0", id: "t2", method: "ping", params: { task: { ttl: 1 } } });
  await tick();
  const replies = s.lines.map((l) => JSON.parse(l));
  for (const r of replies.slice(0, cases.length)) assert.equal(r.error.code, -32603, JSON.stringify(r));
  assert.equal(s.lines.at(-2), '{"jsonrpc":"2.0","id":"t1","error":{"code":-32603,"message":"Server does not support task creation (required for tools/call)"}}');
  assert.equal(s.lines.at(-1), '{"jsonrpc":"2.0","id":"t2","error":{"code":-32603,"message":"Server does not support task creation (required for ping)"}}');
  assert.deepEqual(calls, []);
});

test("an unknown method is -32601 'Method not found', with or without params", async () => {
  const { server } = makeServer();
  const s = await session(server);
  for (const [i, method] of ["resources/list", "prompts/list", "logging/setLevel", "completion/complete", "foo", "", "constructor", "__proto__", "notifications/cancelled"].entries()) s.json({ jsonrpc: "2.0", id: i, method, params: { a: 1 } });
  await tick();
  assert.deepEqual(s.lines, Array.from({ length: 9 }, (_, i) => `{"jsonrpc":"2.0","id":${i},"error":{"code":-32601,"message":"Method not found"}}`));
});

test("ids come back exactly as sent; an id the SDK refused (float, null, object, unsafe) gets no answer", async () => {
  const { server } = makeServer();
  const s = await session(server);
  for (const id of [7, "abc", "", 0, -5, "é😀"]) s.json({ jsonrpc: "2.0", id, method: "ping" });
  for (const raw of ["1.5", "null", '{"a":1}', "true", "9007199254740993", "[1]"]) s.write(`{"jsonrpc":"2.0","id":${raw},"method":"ping"}\n`);
  s.write('{"jsonrpc":"2.0","id":1e3,"method":"ping"}\n');
  await tick();
  assert.deepEqual(s.lines.map((l) => JSON.parse(l).id), [7, "abc", "", 0, -5, "é😀", 1000]);
});

test("what the SDK dropped without a word is dropped: not JSON, not a request, a response, a batch, extra fields", async () => {
  const { server } = makeServer();
  const s = await session(server);
  const silent = [
    "", "   ", "hello", '{"jsonrpc":"2.0","id":6,', "[" + '{"jsonrpc":"2.0","id":1,"method":"ping"}' + "]", '"ping"', "42", "null",
    '{"jsonrpc":"2.0","id":7,"result":{}}', '{"jsonrpc":"2.0","id":7,"error":{"code":-1,"message":"x"}}', '{"jsonrpc":"1.0","id":8,"method":"ping"}',
    '{"id":9,"method":"ping"}', '{"jsonrpc":"2.0","id":10}', '{"jsonrpc":"2.0","id":11,"method":5}', '{"jsonrpc":"2.0","id":12,"method":"ping","result":{}}',
    '{"jsonrpc":"2.0","id":13,"method":"ping","extra":1}', '{"jsonrpc":"2.0","id":14,"method":"ping","params":null}', '{"jsonrpc":"2.0","id":15,"method":"ping","params":[]}',
    '{"jsonrpc":"2.0","id":16,"method":"ping","params":"x"}', '{"jsonrpc":"2.0","id":17,"method":"ping","params":{"_meta":5}}', '{"jsonrpc":"2.0","id":18,"method":"ping","params":{"_meta":{"progressToken":1.5}}}',
    '{"jsonrpc":"2.0","id":19,"method":"foo","params":[]}', "\uFEFF" + '{"jsonrpc":"2.0","id":20,"method":"ping"}', '{"jsonrpc":"2.0","method":"ping"}', '{"jsonrpc":"2.0","method":"notifications/foo"}',
    '{"jsonrpc":"2.0","id":21,"method":"tools/call","params":{"name":"a\u0000b"}}',
  ];
  for (const l of silent) s.write(l + "\n");
  s.write('  {"jsonrpc":"2.0","id":"last","method":"ping"} \r\n');
  await tick();
  assert.deepEqual(s.lines, ['{"result":{},"jsonrpc":"2.0","id":"last"}']);
});

test("notifications/cancelled: the request's answer is never sent; id 0, a finished request or another id type change nothing", async () => {
  const { server } = makeServer();
  const s = await session(server);
  for (const id of [1, "s", 0, 3]) s.json({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "slow", arguments: { ms: 40 } } });
  s.json({ jsonrpc: "2.0", id: 9, method: "ping" });
  await tick(10);
  for (const requestId of [1, "s", 0, "3", 9]) s.json({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId, reason: "user" } });
  s.json({ jsonrpc: "2.0", method: "notifications/cancelled" });
  await tick(80);
  assert.deepEqual(s.lines.map((l) => JSON.parse(l).id), [9, 0, 3]);
});

test("two requests with one id both answer; cancelling that id silences only the later one", async () => {
  const { server } = makeServer();
  const s = await session(server);
  s.json({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "slow", arguments: { ms: 40 } } });
  s.json({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "slow", arguments: { ms: 20 } } });
  s.json({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "slow", arguments: { ms: 30 } } });
  s.json({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "slow", arguments: { ms: 10 } } });
  await tick(5);
  s.json({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 6 } });
  await tick(80);
  assert.deepEqual(s.lines.map((l) => JSON.parse(l).id), [7, 7, 6]);
});

test("a handler that throws, or rejects, answers -32603 with its message; a non-text result is -32602", async () => {
  const { server } = makeServer({
    listTools: () => { throw new Error("sync boom"); },
    callTool: async (name) => {
      if (name === "reject") throw Object.assign(new Error("with code"), { code: -32001, data: { x: 1 } });
      if (name === "string") throw "a string";
      return { content: [{ type: "text", text: undefined }] };
    },
  });
  const s = await session(server);
  s.json({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  s.json({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "reject" } });
  s.json({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "string" } });
  s.json({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "undefined" } });
  await tick();
  assert.deepEqual(s.lines.slice(0, 3), [
    '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"sync boom"}}',
    '{"jsonrpc":"2.0","id":2,"error":{"code":-32001,"message":"with code","data":{"x":1}}}',
    '{"jsonrpc":"2.0","id":3,"error":{"code":-32603,"message":"Internal error"}}',
  ]);
  assert.equal(JSON.parse(s.lines[3]).error.code, -32602);
});

test("server notifications go out whole and in order; after close they are refused, not written", async () => {
  const { server } = makeServer();
  let closed = 0;
  server.onclose = () => closed++;
  await assert.rejects(server.notification({ method: "notifications/claude/channel", params: {} }), /Not connected/);
  const s = await session(server);
  await server.notification({ method: "notifications/claude/channel", params: { content: "é", meta: { seq: "1" } } });
  assert.equal(s.lines[0], '{"method":"notifications/claude/channel","params":{"content":"é","meta":{"seq":"1"}},"jsonrpc":"2.0"}');
  await server.close();
  await server.close();
  assert.equal(closed, 1);
  await assert.rejects(server.notification({ method: "notifications/claude/channel", params: {} }), /Not connected/);
});

test("stdin ending closes the server: onclose runs once, and a request still running is never answered", async () => {
  const { server } = makeServer();
  let closed = 0;
  server.onclose = () => closed++;
  const s = await session(server);
  s.json({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow", arguments: { ms: 30 } } });
  s.json({ jsonrpc: "2.0", id: 2, method: "ping" });
  await tick(5);
  s.input.end('{"jsonrpc":"2.0","id":3,"method":"ping"}'); // no newline: never a message
  await tick(60);
  assert.equal(closed, 1);
  assert.deepEqual(s.lines, ['{"result":{},"jsonrpc":"2.0","id":2}']);
  assert.equal(s.input.listenerCount("data"), 0);
});

test("an error on stdout (EPIPE) closes the server instead of crashing it", async () => {
  const { server } = makeServer();
  let closed = 0;
  server.onclose = () => closed++;
  const input = new PassThrough();
  const output = new Writable({ write: (_c, _e, cb) => cb(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })) });
  await server.connect(input, output);
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await tick(10);
  assert.equal(closed, 1);
  await assert.rejects(server.notification({ method: "notifications/claude/channel", params: {} }), /Not connected/);
});

test("connect twice is refused, as the SDK refused it", async () => {
  const { server } = makeServer();
  await session(server);
  await assert.rejects(server.connect(new PassThrough(), new PassThrough()), /Already connected/);
});

test("an onclose that throws, when stdin ends, is not an unhandled rejection", async () => {
  const { server } = makeServer();
  server.onclose = () => { throw new Error("watcher stop failed"); };
  const unhandled = [];
  const note = (e) => unhandled.push(e);
  process.on("unhandledRejection", note);
  const s = await session(server);
  s.input.end();
  await tick(20);
  process.off("unhandledRejection", note);
  assert.deepEqual(unhandled, []);
});

// ---------- the client's name, when an app does not wait for the initialize answer ----------

const initLine = (id, name) => JSON.stringify({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } } }) + "\n";
const INITIALIZED = '{"jsonrpc":"2.0","method":"notifications/initialized"}\n';

test("initialize and notifications/initialized in one chunk: the app is named (the SDK lost the name here)", async () => {
  const { server } = makeServer();
  const seen = [];
  server.oninitialized = () => seen.push(server.clientInfo?.name);
  const s = await session(server);
  s.write(initLine(1, "claude-code") + INITIALIZED + '{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
  await tick();
  assert.deepEqual(seen, ["claude-code"]);
  assert.equal(s.lines.length, 2);
});

test("initialize twice, then initialized, all in one chunk: the latest name, once", async () => {
  const { server } = makeServer();
  const seen = [];
  server.oninitialized = () => seen.push(server.clientInfo?.name);
  const s = await session(server);
  s.write(initLine(1, "claude-code") + initLine(2, "codex") + INITIALIZED);
  await tick();
  assert.deepEqual(seen, ["codex"]);
});

test("initialized with no initialize before it still runs, with no name; an invalid initialize leaves the name as it was", async () => {
  const { server } = makeServer();
  const seen = [];
  server.oninitialized = () => seen.push(server.clientInfo?.name);
  const s = await session(server);
  s.write(INITIALIZED);
  await tick();
  s.write(initLine(1, "claude-code") + INITIALIZED);
  await tick();
  s.write('{"jsonrpc":"2.0","id":2,"method":"initialize","params":{}}\n' + INITIALIZED);
  await tick();
  assert.deepEqual(seen, [undefined, "claude-code", "claude-code"]);
});

test("oninitialized never runs after close, and one that throws is not an unhandled rejection", async () => {
  const { server } = makeServer();
  let runs = 0;
  server.oninitialized = () => { runs++; throw new Error("boom"); };
  const unhandled = [];
  const note = (e) => unhandled.push(e);
  process.on("unhandledRejection", note);
  const s = await session(server);
  s.write(INITIALIZED);
  await tick();
  // close in the same turn the chunk is read: after the server's own listener, before its queued steps
  let closing;
  s.input.once("data", () => { closing = server.close(); });
  s.input.write(initLine(1, "x") + INITIALIZED);
  await tick(20);
  await closing;
  process.off("unhandledRejection", note);
  assert.equal(runs, 1);
  assert.deepEqual(unhandled, []);
});
