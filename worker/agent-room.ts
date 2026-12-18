import { DurableObject } from "cloudflare:workers";
import { Room, ROOM_STATS } from "../lib/room";
import { memberOf, roomRequest, push, type Effects } from "../lib/room-api";
import { checkRateLimit } from "../lib/rate-limit";
import { incrementStatStatement, roomSummaryStatement } from "../lib/stats";
import { sendAll } from "../lib/ws-errors";
import { checkDocLink, briefLink, briefState } from "../lib/room-doc";
import { briefAfterCall } from "../lib/room-brief";
import { roomFeatures } from "../lib/room-features";
import { Recorder } from "../lib/room-recorder";
import { recorderDeps } from "../lib/room-parts";
import { roomAlarm } from "../lib/room-alarm";
import { broadcastUpdate, closeLiveConnections } from "../lib/broadcast";

/** idx is null until the socket says hello with a key; `more` while a batch is still waiting. */
type Attachment = { idx: number | null; at: number; more?: boolean };
/** Live connections per room, and per member: a couple each is plenty. */
const MAX_SOCKETS = 16;
const PER_MEMBER = 2;
/** A socket that hasn't said hello by then is closed, so strangers can't fill the room. */
const HELLO_MS = 10_000;
const PING = '{"type":"ping"}';

/**
 * One agent room (lib/room.ts) in its own SQLite storage. Requests come only from the public
 * routes (src/pages/api/rooms/, and the live upgrade in src/worker.ts). An alarm expires messages,
 * sends the usage counts to D1, and deletes the room once it has been quiet long enough, so
 * nothing outlives its lifetime even if nobody calls again.
 *
 * Live connections (R8) use the Hibernation API: the object sleeps between messages, and
 * keep-alive pings are answered without waking it. The member's key arrives in the first
 * message, never in the URL. A connection receives each new message the moment it's sent, but
 * confirming is still explicit ({"type":"ack","since":N}), so a client that drops a message gets it again.
 */
type Env = { DB: D1Database; FILES?: R2Bucket; ROOM_FEATURES?: string; SITE_ORIGIN?: string };
/** The longest the alarm waits for one save run of the recording. */
const ALARM_SAVE_MS = 20_000;
/** Where a room's files live in R2: under the room, so a closed room's files are easy to find. An R2
 *  lifecycle rule deletes anything under rooms/ after 8 days, in case a delete here ever fails. */
const fileKey = (roomId: string, id: string) => `rooms/${roomId}/${id}`;

export class AgentRoom extends DurableObject<Env> {
  /** The feature switches that are on (lib/room-features.ts): none on the live site until each is turned on. */
  private features = roomFeatures(this.env.ROOM_FEATURES);
  /** Where a transcript part's link points: this site (staging names its own address). */
  private docOrigin = this.env.SITE_ORIGIN || "https://mdshare.live";
  private room = new Room(this.ctx.storage.sql, this.features, this.docOrigin);
  /** The recording's saver. It asks for the room each time: closing a room replaces the object. */
  private recorder = new Recorder(
    () => this.room,
    recorderDeps(this.env.DB, { broadcast: broadcastUpdate, closeLive: (id) => closeLiveConnections(id) }),
    () => this.pushEvents()
  );
  /** Callers of wait (wait_for_messages), by member: each is woken when a message is delivered to them. */
  private waiters = new Map<number, Set<(gone: boolean) => void>>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, '{"type":"pong"}'));
  }

  async fetch(request: Request): Promise<Response> {
    const now = Date.now();
    if (request.headers.get("Upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      if (!this.room.exists()) {
        // closed with a code the client knows is final, so it stops reconnecting
        server.accept();
        server.close(4004, "Not found");
        return new Response(null, { status: 101, webSocket: client });
      }
      for (const ws of this.sockets()) {
        const a = ws.deserializeAttachment() as Attachment;
        if (a.idx === null && now - a.at > HELLO_MS) closeQuietly(ws, 4008, "Say hello with your key first");
      }
      if (this.sockets().length >= MAX_SOCKETS) return Response.json({ error: "Too many connections" }, { status: 429 });
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ idx: null, at: now } satisfies Attachment);
      return new Response(null, { status: 101, webSocket: client });
    }
    this.syncSockets();
    const roomId = this.room.exists() ? this.room.roomId() : "";
    const response = await roomRequest(this.room, roomId, request, now, this.effects());
    // the brief's state, at most every 15 minutes and only after a call (never from the alarm). It reads
    // this.room again after its wait, and never changes or fails the response in hand
    await briefAfterCall({ room: () => this.room, briefState: (doc, link) => briefState(this.env.DB, doc, link), pushEvents: () => this.pushEvents() }, now);
    await this.emptyTrash(roomId);
    await this.schedule(now);
    return response;
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string" || message.length > 2048) return closeQuietly(ws, 1009, "Message too large");
    let msg: { type?: string; key?: unknown; since?: unknown };
    try {
      msg = JSON.parse(message);
    } catch {
      return closeQuietly(ws, 1003, "Send JSON");
    }
    const now = Date.now();
    const since = Number.isSafeInteger(msg.since) && (msg.since as number) > 0 ? (msg.since as number) : 0;
    const att = ws.deserializeAttachment() as Attachment;
    const idx = att.idx;

    if (msg.type === "hello" && idx === null) {
      const me = await memberOf(this.room, typeof msg.key === "string" ? msg.key : null);
      if (!me) return closeQuietly(ws, 4004, "Not found");
      // a member's oldest connections make way for a new one
      const theirs = this.sockets()
        .map((s) => ({ s, a: s.deserializeAttachment() as Attachment }))
        .filter((x) => x.s !== ws && x.a.idx === me.idx)
        .sort((x, y) => x.a.at - y.a.at) // getWebSockets() isn't in any order
        .map((x) => x.s);
      for (const old of theirs.slice(0, Math.max(0, theirs.length - PER_MEMBER + 1))) closeQuietly(old, 4009, "Replaced by a newer connection");
      this.room.expire(now);
      this.pushEvents(); // before this member's batch: events are pushed in number order
      const batch = this.room.receive(me, since, now);
      ws.serializeAttachment({ idx: me.idx, at: att.at, more: batch.has_more } satisfies Attachment);
      sendAll([ws], JSON.stringify({ type: "messages", ...batch }));
    } else if (msg.type === "ack" && idx !== null) {
      const me = this.memberAt(idx);
      if (!me) return closeQuietly(ws, 4003, "Removed from the room");
      if (!checkRateLimit(`${this.room.roomId()}:${idx}`, "room-receive", { max: 60, windowSec: 60 }).allowed) return;
      this.room.touch(idx, now);
      if (since) this.room.confirmHanded(me, since, now);
      // more than one batch was waiting: send the next once this one is confirmed
      if (att.more) {
        const batch = this.room.receive(me, 0, now);
        ws.serializeAttachment({ ...att, more: batch.has_more } satisfies Attachment);
        sendAll([ws], JSON.stringify({ type: "messages", ...batch }));
      }
    } else {
      return closeQuietly(ws, 1008, idx === null ? "Say hello with your key first" : msg.type === "hello" ? "Already said hello" : "Unknown message");
    }
    await this.schedule(now);
  }

  /**
   * The client closed (or its connection broke). Answer the close, so the socket leaves
   * getWebSockets(): until then it stays listed, and sending to it throws.
   */
  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    closeQuietly(ws, code === 1005 || code === 1006 ? 1000 : code, "Closed");
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    closeQuietly(ws, 1011, "Connection error");
  }

  /** The alarm's steps are in lib/room-alarm.ts, which always ends by setting the next alarm. */
  async alarm(): Promise<void> {
    await roomAlarm(
      {
        room: () => this.room,
        syncSockets: () => this.syncSockets(),
        pushEvents: () => this.pushEvents(),
        emptyTrash: (roomId) => this.emptyTrash(roomId),
        wipe: () => this.wipe("Room deleted", "expired"),
        tellExpired: (senders) => {
          for (const ws of this.sockets()) {
            const { idx } = ws.deserializeAttachment() as Attachment;
            const me = idx === null ? null : this.memberAt(idx);
            if (me && senders.includes(me.idx)) sendAll([ws], JSON.stringify({ type: "expired", expired: this.room.notices(me) }));
          }
        },
        flushStats: () => this.flushStats(),
        save: async (now) => {
          if (this.recorder.busy) return false; // a run is going on: the alarm comes back later
          let timer: ReturnType<typeof setTimeout> | undefined;
          const done = await Promise.race([this.recorder.flush(now).then(() => true), new Promise<boolean>((late) => (timer = setTimeout(() => late(false), ALARM_SAVE_MS)))]);
          clearTimeout(timer);
          return done;
        },
        clock: () => Date.now(),
        setAlarm: (at) => this.setAlarm(at),
      },
      Date.now()
    );
  }

  private effects(): Effects {
    return {
      delivered: (seq) => {
        const to = new Set(this.room.recipientsOf(seq));
        for (const idx of to) this.wake(idx);
        const msg = this.room.message(seq);
        if (!msg || !to.size) return;
        // a connection that is closing is skipped: one gone socket must not fail the send that stored the message.
        // Not to a socket still owed a batch either: confirming this message would confirm the held-back ones unseen.
        const ready = this.sockets().filter((ws) => {
          const att = ws.deserializeAttachment() as Attachment;
          return to.has(att.idx ?? -1) && !att.more;
        });
        // a pushed message counts as handed out: the member's ack of its seq confirms it
        for (const ws of ready) this.room.handedOut((ws.deserializeAttachment() as Attachment).idx!, seq);
        sendAll(ready, JSON.stringify({ type: "message", ...msg }));
      },
      removed: (idx) => {
        this.wake(idx, true);
        for (const ws of this.sockets()) if ((ws.deserializeAttachment() as Attachment).idx === idx) closeQuietly(ws, 4003, "Removed from the room");
      },
      closed: () => this.wipe("Room closed", "closed"),
      waitFor: (idx, ms) => {
        const start = Date.now();
        return new Promise<number | null>((resolve) => {
          const set = this.waiters.get(idx) ?? new Set();
          this.waiters.set(idx, set);
          const done = (gone: boolean) => {
            clearTimeout(timer);
            set.delete(done);
            if (!set.size) this.waiters.delete(idx);
            resolve(gone ? null : Date.now() - start);
          };
          const timer = setTimeout(() => done(false), ms);
          set.add(done);
        });
      },
      putFile: async (id, bytes, mime) => {
        if (!this.env.FILES) throw new Error("no FILES bucket bound");
        await this.env.FILES.put(fileKey(this.room.roomId(), id), bytes, { httpMetadata: { contentType: mime } });
      },
      getFile: async (id) => (await this.env.FILES?.get(fileKey(this.room.roomId(), id)))?.body ?? null,
      checkDoc: async (url) => {
        const r = await checkDocLink(this.env.DB, url);
        return "error" in r ? r.error : null;
      },
      briefLink: (url) => briefLink(this.env.DB, url),
      briefState: (doc, link) => briefState(this.env.DB, doc, link),
      recorder: this.recorder,
    };
  }

  private memberAt(idx: number) {
    return this.room.exists() ? this.room.memberAt(idx) : null;
  }

  /** Hands the room's new events to live connections, lowest number first (lib/room-api.ts push). */
  private pushEvents() {
    if (this.room.exists()) push(this.room, this.effects());
  }

  private sockets(): WebSocket[] {
    return this.ctx.getWebSockets();
  }

  /** A live connection counts as checking in: its last keep-alive is when its member was last seen. */
  private syncSockets() {
    if (!this.room.exists()) return;
    for (const ws of this.sockets()) {
      const { idx } = ws.deserializeAttachment() as Attachment;
      const at = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime();
      if (idx !== null && at) this.room.touch(idx, at);
    }
  }

  private async schedule(now: number) {
    if (!this.room.exists()) return;
    const { nextAt } = this.room.nextWake(now);
    if (nextAt !== null) await this.setAlarm(nextAt);
  }

  /** Sets the alarm. A passing hiccup is retried; but a room must never be left with no alarm at all
   *  (nothing would expire), so if none is set after that, the error stands. */
  private async setAlarm(at: number) {
    for (let attempt = 1; ; attempt++) {
      try {
        return void (await this.ctx.storage.setAlarm(at));
      } catch (err) {
        console.error("room setAlarm failed", { attempt, error: err instanceof Error ? err.message : String(err) });
        if (attempt >= 2) {
          if ((await this.ctx.storage.getAlarm().catch(() => null)) !== null) return;
          throw err;
        }
      }
    }
  }

  /** Writes the room's usage counts (no content) to the D1 stats table, and its anonymous summary
   *  (lib/room.ts summary) to room_summaries: `ended` when the room is about to be wiped. */
  private async flushStats(ended: "closed" | "expired" | null = null) {
    if (!this.room.exists()) return;
    if (!this.room.counted()) return void this.room.clearStats(this.room.peekStats());
    const stats = this.room.peekStats();
    const db = this.env.DB;
    const rows = ROOM_STATS.filter((k) => stats[k]).map((k) => incrementStatStatement(db, k, stats[k]!));
    if (rows.length) await db.batch(rows);
    this.room.clearStats(stats); // only once written: a failed batch keeps them for the next try
    const now = Date.now();
    // a summary that fails to write is logged, never in the room's way; the next flush writes it again
    await roomSummaryStatement(db, this.room.summary(now, ended), now)
      .run()
      .catch((err: unknown) => console.error("room summary write failed", String(err)));
  }

  /** Closes every connection and deletes everything the room kept. */
  /** Wakes this member's waiting calls: a message for them, or (gone) they were removed or the room closed. */
  private wake(idx: number, gone = false) {
    for (const done of [...(this.waiters.get(idx) ?? [])]) done(gone);
  }

  /** Deletes the files the room let go of (saved by everyone, expired, never sent) from R2. A failed
   *  delete is logged and left to R2's lifecycle rule. */
  private async emptyTrash(roomId: string) {
    const ids = this.room.takeTrash();
    if (!ids.length || !roomId || !this.env.FILES) return;
    await this.env.FILES.delete(ids.map((id) => fileKey(roomId, id))).catch((err: unknown) => console.error("room file delete failed", String(err)));
  }

  private async wipe(reason: string, ended: "closed" | "expired") {
    // every file the room holds goes with it
    const roomId = this.room.exists() ? this.room.roomId() : "";
    const files = this.room.allFileIds();
    if (roomId && files.length && this.env.FILES) {
      await this.env.FILES.delete(files.map((id) => fileKey(roomId, id))).catch((err: unknown) => console.error("room file delete failed", String(err)));
    }
    this.room.takeTrash();
    await this.flushStats(ended).catch((err) => console.error("room stats flush failed", String(err)));
    for (const ws of this.sockets()) closeQuietly(ws, 4000, reason);
    await this.ctx.storage.deleteAll();
    this.room = new Room(this.ctx.storage.sql, this.features, this.docOrigin);
    // closing: every waiting call answers "not found", not "nothing new"
    for (const idx of [...this.waiters.keys()]) this.wake(idx, true);
  }
}

/** Closes a socket that may already be closing or closed. */
function closeQuietly(ws: WebSocket, code: number, reason: string) {
  try {
    ws.close(code, reason);
  } catch {
    // already closed
  }
}
