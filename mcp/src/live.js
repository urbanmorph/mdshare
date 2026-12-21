// A live connection to one agent room (R8), for `mdshare-mcp listen` and watch_room (channels).
// New messages arrive the moment they're sent. Confirming stays explicit: call ack(seq) once a
// message has been handled, so one that's dropped on the way comes again.
//
// It uses the WebSocket built into Node 22 and later. On older Node it falls back to asking the
// room every 30 seconds, which works the same, only slower.

const PING_MS = 60_000;
/** A socket that has neither opened nor failed by then is given up, and another tried. */
const CONNECT_MS = 30_000;
const POLL_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;
/** The room closed the connection for good: room closed or gone, removed, wrong key, replaced by
 *  another connection of yours (reconnecting would knock that one off in turn), or a protocol error. */
const FINAL = new Set([1008, 4000, 4003, 4004, 4009]);
/** Of those, the room closed (4000), this member was removed (4003), or the room or key is unknown (4004). */
const GONE = new Set([4000, 4003, 4004]);

/**
 * @param {object} o
 * @param {string} o.base       the mdshare origin, e.g. https://mdshare.live
 * @param {string} o.id         room id
 * @param {string} o.key        member key (sent in the first message, never in the URL)
 * @param {(m: {seq:number, from:string, at:string, text:string}) => void} o.onMessage
 * @param {(expired: {seq:number, unread_by:string[]}[]) => void} [o.onExpired]
 * @param {(why: string, gone: boolean) => void} [o.onEnd]  the room ended the connection for good;
 *                                              gone: the room or this member's place in it is no more
 * @param {(note: string) => void} [o.onStatus] connected, reconnecting, polling
 * @param {(path: string) => Promise<any>} o.receive  a room receive call (path → data), for polling
 * @param {number} [o.since]    the cursor confirmed so far
 * @param {typeof WebSocket} [o.WebSocketImpl]
 * @param {{setTimeout: Function, clearTimeout: Function, setInterval: Function, clearInterval: Function}} [o.clock]  a test's timers
 */
export function connectRoom(o) {
  const WS = "WebSocketImpl" in o ? o.WebSocketImpl : globalThis.WebSocket;
  const clock = o.clock ?? {
    setTimeout: (f, ms) => setTimeout(f, ms),
    clearTimeout: (t) => clearTimeout(t),
    setInterval: (f, ms) => setInterval(f, ms),
    clearInterval: (t) => clearInterval(t),
  };
  let since = o.since ?? 0;
  let stopped = false;
  let ws = null; // the current socket: events from any other one are ignored
  // Until stopped, one of these is always pending, so the watcher can't fall idle: `next` (the
  // connect timeout, a reconnect or the next poll), or `ping` on an open socket.
  let next = null;
  let ping = null;
  let backoff = 1000;
  const seen = new Set();

  const deliver = (m) => {
    if (seen.has(m.seq)) return; // a message delivered again before it was confirmed
    seen.add(m.seq);
    o.onMessage(m);
  };
  const end = (why, gone = false) => {
    if (stopped) return;
    stop();
    o.onEnd?.(why, gone);
  };
  // only a timer that is set: Node 18's mock timers (the tests) lose another timer when given null
  const clearTimers = () => {
    if (next) clock.clearTimeout(next);
    if (ping) clock.clearInterval(ping);
    next = ping = null;
  };

  function open() {
    clearTimers();
    const sock = new WS(`${o.base.replace(/^http/, "ws")}/api/rooms/${o.id}/live`);
    ws = sock;
    const current = (f) => (e) => {
      if (ws === sock && !stopped) f(e);
    };
    // a network that swallows packets gives no answer at all: give up on the socket after a while
    next = clock.setTimeout(current(() => lost(1006, `no answer in ${CONNECT_MS / 1000} s`)), CONNECT_MS);
    sock.onopen = current(() => {
      clearTimers();
      backoff = 1000;
      sock.send(JSON.stringify({ type: "hello", key: o.key, since }));
      ping = clock.setInterval(() => sock.readyState === 1 && sock.send('{"type":"ping"}'), PING_MS);
      o.onStatus?.("connected");
    });
    sock.onmessage = current((e) => {
      let msg;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.type === "messages") {
        for (const m of msg.messages) deliver(m);
        if (msg.expired?.length) o.onExpired?.(msg.expired);
      } else if (msg.type === "message") {
        const { type, ...m } = msg; // eslint-disable-line no-unused-vars
        deliver(m);
      }
      else if (msg.type === "expired") o.onExpired?.(msg.expired);
    });
    sock.onclose = current((e) => {
      if (FINAL.has(e.code)) return end(e.reason || "The room ended the connection", GONE.has(e.code));
      lost(e.code, e.reason);
    });
    // Node's WebSocket fires only `error` when it can't connect (no network, no DNS, refused, HTTP 502):
    // no `close` follows. On an open socket a `close` may follow; lost() has let go of it by then.
    sock.onerror = current(() => lost(1006, ""));
  }

  /** The current socket is lost: let go of it (its later events don't count), try again after the backoff. */
  function lost(code, reason) {
    const sock = ws;
    ws = null;
    clearTimers();
    if (sock.readyState <= 1) sock.close();
    o.onStatus?.(`reconnecting in ${Math.round(backoff / 1000)} s (closed ${code}${reason ? `: ${reason}` : ""})`);
    next = clock.setTimeout(open, backoff);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  }

  async function poll() {
    if (stopped) return;
    try {
      const data = await o.receive(`/api/rooms/${o.id}/receive?key=${o.key}${since ? `&since=${since}` : ""}`);
      for (const m of data.messages) deliver(m);
      if (data.expired?.length) o.onExpired?.(data.expired);
    } catch (err) {
      if (/doesn't open a room/.test(err.message)) return end(err.message, true);
      o.onStatus?.(`couldn't reach the room (${err.message}); trying again`);
    }
    if (!stopped) next = clock.setTimeout(poll, POLL_MS);
  }

  function stop() {
    stopped = true;
    clearTimers();
    if (ws && ws.readyState <= 1) ws.close(1000, "done");
  }

  if (typeof WS === "function") open();
  else {
    o.onStatus?.("polling every 30 s (Node 22 or later gets messages the moment they're sent)");
    poll();
  }

  return {
    /** Confirms everything up to seq: deleted for you, never delivered again. */
    ack(seq) {
      if (!(seq > since)) return;
      since = seq;
      for (const s of seen) if (s <= seq) seen.delete(s);
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "ack", since }));
    },
    get since() {
      return since;
    },
    stop,
  };
}
