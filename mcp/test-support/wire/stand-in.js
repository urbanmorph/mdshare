// A stand-in mdshare for the wire tests: the few API answers the cases need, and an agent room's live
// connection (a minimal WebSocket server, Node built-ins only). It records what reaches it.
import { createServer } from "node:http";
import { createHash } from "node:crypto";

const MEMBERS = { message_ttl_hours: 1, members: [{ label: "Sathya", state: "live", last_seen: null, you: true }] };

/** One unmasked server frame: text (opcode 1) or close (opcode 8). */
function frame(opcode, payload) {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len])
    : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(len)); return b; })()]);
  return Buffer.concat([head, payload]);
}

/** The client's frames (masked), as { opcode, payload }; partial frames wait for more bytes. */
function readFrames(state, chunk) {
  state.buf = Buffer.concat([state.buf, chunk]);
  const out = [];
  for (;;) {
    const b = state.buf;
    if (b.length < 2) break;
    let len = b[1] & 127;
    let off = 2;
    if (len === 126) { if (b.length < 4) break; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) break; len = Number(b.readBigUInt64BE(2)); off = 10; }
    const masked = b[1] & 128;
    const total = off + (masked ? 4 : 0) + len;
    if (b.length < total) break;
    const mask = masked ? b.subarray(off, off + 4) : null;
    const payload = Buffer.from(b.subarray(off + (masked ? 4 : 0), total));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    out.push({ opcode: b[0] & 15, payload });
    state.buf = b.subarray(total);
  }
  return out;
}

export async function startStandIn() {
  const log = [];
  let socket = null;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let size = 0;
    for await (const c of req) size += c.length;
    log.push({ api: `${req.method} ${url.pathname}`, client: req.headers["x-room-client"] ?? null, ...(size ? { body_bytes: size } : {}) });
    const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    const doc = /^\/api\/d\/([^/]+)$/.exec(url.pathname);
    if (doc) {
      const [kind, arg, tag] = doc[1].split("-");
      if (kind === "slow") return setTimeout(() => { res.writeHead(200, { "content-type": "text/markdown" }); res.end(`# Doc ${tag}\n`); }, Number(arg));
      if (kind === "big") { res.writeHead(200, { "content-type": "text/markdown" }); return res.end("# Big\n" + "x".repeat(Number(arg))); }
      if (kind === "fail") return setTimeout(() => json(500, { error: "boom" }), Number(arg));
      if (kind === "hang") return; // never answers: the package's own timeout ends the call
    }
    if (req.method === "POST" && url.pathname === "/api/documents") return json(201, { document_id: "doc1", admin_key: "adm_k", admin_url: "http://x/d/doc1?key=adm_k", expires_at: null });
    if (req.method === "POST" && /^\/api\/d\/doc1\/links$/.test(url.pathname)) return json(201, { url: "http://x/d/doc1?key=sh_k" });
    if (/^\/api\/rooms\/[^/]+\/status$/.test(url.pathname)) return json(200, MEMBERS);
    json(404, { error: "Not found" });
  });
  server.on("upgrade", (req, sock) => {
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket = sock;
    log.push({ ws: "open", path: new URL(req.url, "http://x").pathname });
    const state = { buf: Buffer.alloc(0) };
    sock.on("data", (chunk) => {
      for (const f of readFrames(state, chunk)) {
        if (f.opcode === 1) log.push({ ws: "from client", type: JSON.parse(f.payload).type });
        if (f.opcode === 8) { log.push({ ws: "client closed", code: f.payload.length >= 2 ? f.payload.readUInt16BE(0) : null }); sock.end(); }
      }
    });
    sock.on("error", () => {});
    sock.on("close", () => { if (socket === sock) socket = null; log.push({ ws: "socket gone" }); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    log,
    /** Sends a JSON text frame to the connected room client. */
    send: (obj) => socket?.write(frame(1, Buffer.from(JSON.stringify(obj)))),
    /** Closes the room connection with a code (4004: the room is gone). */
    close: (code, reason) => {
      const p = Buffer.alloc(2 + Buffer.byteLength(reason));
      p.writeUInt16BE(code, 0);
      p.write(reason, 2);
      socket?.write(frame(8, p));
    },
    connected: () => socket !== null,
    stop: () => { server.close(); server.closeAllConnections(); socket?.destroy(); },
  };
}
