// A live connection to one agent room (R8), for `mdshare-mcp listen` and watch_room (channels).
// New messages arrive the moment they're sent. Confirming stays explicit: call ack(seq) once a
// message has been handled, so one that's dropped on the way comes again.
//
// It uses the WebSocket built into Node 22 and later. On older Node it falls back to asking the
// room every 30 seconds, which works the same, only slower.

const PING_MS = 60_000;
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
 */
export function connectRoom(o) {
  const WS = "WebSocketImpl" in o ? o.WebSocketImpl : globalThis.WebSocket;
  let since = o.since ?? 0;
  let stopped = false;
  let ws = null;
  let timer = null;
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

  function open() {
    ws = new WS(`${o.base.replace(/^http/, "ws")}/api/rooms/${o.id}/live`);
    ws.onopen = () => {
      backoff = 1000;
      ws.send(JSON.stringify({ type: "hello", key: o.key, since }));
      timer = setInterval(() => ws.readyState === 1 && ws.send('{"type":"ping"}'), PING_MS);
      o.onStatus?.("connected");
    };
    ws.onmessage = (e) => {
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
    };
    ws.onclose = (e) => {
      clearInterval(timer);
      if (stopped) return;
      if (FINAL.has(e.code)) return end(e.reason || "The room ended the connection", GONE.has(e.code));
      o.onStatus?.(`reconnecting in ${Math.round(backoff / 1000)} s (closed ${e.code}${e.reason ? `: ${e.reason}` : ""})`);
      timer = setTimeout(open, backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    };
    ws.onerror = () => {}; // onclose follows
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
    if (!stopped) timer = setTimeout(poll, POLL_MS);
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
    clearTimeout(timer);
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
