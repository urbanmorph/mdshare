// An agent room: a small mailbox that a few members' agents share (supporting-docs/agent-rooms-prd).
// A message waits only until every recipient has confirmed it, or until the room's message lifetime
// passes; then it's deleted. Nothing about a message is kept afterwards.
//
// This is the room's logic over the Durable Object's SQLite (worker/agent-room.ts). It is
// synchronous on purpose: a Durable Object runs one request at a time, and SQL with no `await`
// in between commits as one unit, so each call is atomic without explicit transactions.
// Callers pass key *hashes* (lib/tokens.ts hashToken), so raw keys never reach storage.

export const ROOM = {
  minMembers: 2,
  maxMembers: 8,
  labelMax: 40,
  textMaxBytes: 8 * 1024,
  maxPending: 100,
  receiveBatch: 50,
  ttlDefaultMs: 24 * 3_600_000,
  ttlMinMs: 3_600_000,
  ttlMaxMs: 7 * 24 * 3_600_000,
  /** checked in this recently means listening now */
  liveMs: 2 * 60_000,
  /** a quiet room is deleted this long after its last message lifetime ran out */
  graceMs: 7 * 24 * 3_600_000,
} as const;

/** The slice of the Durable Object SQL API (ctx.storage.sql) the room uses. */
export type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): unknown[] } };

export class RoomError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Member = { idx: number; label: string };
export type MemberState = { label: string; state: "live" | "async" | "away"; last_seen: string | null; you?: true };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), room_id TEXT NOT NULL, ttl_ms INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (idx INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE COLLATE NOCASE, key_hash TEXT NOT NULL UNIQUE, last_seen INTEGER);
CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, sender INTEGER NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_at ON messages (at);
CREATE TABLE IF NOT EXISTS pending (member INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (member, seq)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS pending_seq ON pending (seq);
CREATE TABLE IF NOT EXISTS notices (sender INTEGER NOT NULL, seq INTEGER NOT NULL, unread_by TEXT NOT NULL, PRIMARY KEY (sender, seq)) WITHOUT ROWID;
`;

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const bytes = (s: string) => new TextEncoder().encode(s).length;

export class Room {
  private sql: Sql;
  constructor(sql: Sql) {
    this.sql = sql;
  }

  /** Whether this room was created. Nothing is written until then, so an unknown room ID leaves no storage. */
  exists(): boolean {
    // cached once true: a room is only ever deleted by wiping the whole Durable Object
    this.created ||= this.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").length > 0 && this.meta() !== null;
    return this.created;
  }
  private created = false;

  private rows<T>(query: string, ...b: unknown[]): T[] {
    return this.sql.exec(query, ...b).toArray() as T[];
  }

  private meta() {
    return this.rows<{ room_id: string; ttl_ms: number; created_at: number }>("SELECT room_id, ttl_ms, created_at FROM meta")[0] ?? null;
  }

  private ttl() {
    const m = this.exists() ? this.meta() : null;
    if (!m) throw new RoomError(404, "Room not found");
    return m;
  }

  create(roomId: string, members: { label: string; keyHash: string }[], ttlMs: number, now: number) {
    if (this.exists()) throw new RoomError(409, "Room already exists");
    this.sql.exec(SCHEMA);
    this.sql.exec("INSERT INTO meta (id, room_id, ttl_ms, created_at) VALUES (1, ?, ?, ?)", roomId, ttlMs, now);
    members.forEach((m, idx) => this.sql.exec("INSERT INTO members (idx, label, key_hash) VALUES (?, ?, ?)", idx, m.label, m.keyHash));
  }

  member(keyHash: string): Member | null {
    const m = this.rows<Member>("SELECT idx, label FROM members WHERE key_hash = ?", keyHash)[0];
    return m ? { idx: m.idx, label: m.label } : null;
  }

  private seen(me: Member, now: number) {
    this.sql.exec("UPDATE members SET last_seen = ? WHERE idx = ?", now, me.idx);
  }

  send(me: Member, text: string, to: string[] | undefined, now: number) {
    const { ttl_ms, created_at } = this.ttl();
    const body = typeof text === "string" ? text.trim() : "";
    if (!body) throw new RoomError(400, "Message text is required");
    if (bytes(body) > ROOM.textMaxBytes) throw new RoomError(413, `Message is too long (max ${ROOM.textMaxBytes} bytes)`);

    const others = this.rows<{ idx: number; label: string; last_seen: number | null }>(
      "SELECT idx, label, last_seen FROM members WHERE idx != ? ORDER BY idx",
      me.idx
    );
    let recipients = others;
    if (to && to.length) {
      const byLabel = new Map(others.map((o) => [o.label.toLowerCase(), o]));
      recipients = [];
      for (const label of new Set(to.map((t) => String(t).trim().toLowerCase()))) {
        const r = byLabel.get(label);
        if (!r) throw new RoomError(400, `No other member is called "${label}"`);
        recipients.push(r);
      }
    }
    // Nobody it's addressed to has checked in for a whole message lifetime: not a live conversation.
    if (recipients.every((r) => now - (r.last_seen ?? created_at) > ttl_ms)) {
      throw new RoomError(409, "This room is dormant: nobody you're writing to has checked in for a whole message lifetime");
    }
    const waiting = this.rows<{ n: number }>("SELECT COUNT(*) AS n FROM messages")[0].n;
    if (waiting >= ROOM.maxPending) throw new RoomError(429, `${ROOM.maxPending} messages are already waiting to be picked up`);

    this.seen(me, now);
    const { seq } = this.rows<{ seq: number }>(
      "INSERT INTO messages (sender, body, at) VALUES (?, ?, ?) RETURNING seq",
      me.idx,
      body,
      now
    )[0];
    for (const r of recipients) this.sql.exec("INSERT INTO pending (member, seq) VALUES (?, ?)", r.idx, seq);
    return { seq, to: recipients.map((r) => r.label), members: this.states(me, now) };
  }

  /** Confirms everything up to `since`, then returns what is still waiting for this member. */
  receive(me: Member, since: number, now: number) {
    this.ttl();
    this.seen(me, now);
    if (since > 0) {
      this.sql.exec("DELETE FROM pending WHERE member = ? AND seq <= ?", me.idx, since);
      this.sql.exec("DELETE FROM messages WHERE seq <= ? AND NOT EXISTS (SELECT 1 FROM pending p WHERE p.seq = messages.seq)", since);
      this.sql.exec("DELETE FROM notices WHERE sender = ? AND seq <= ?", me.idx, since);
    }
    const found = this.rows<{ seq: number; from: string; text: string; at: number }>(
      `SELECT m.seq, s.label AS "from", m.body AS text, m.at FROM pending p
       JOIN messages m ON m.seq = p.seq JOIN members s ON s.idx = m.sender
       WHERE p.member = ? ORDER BY p.seq LIMIT ?`,
      me.idx,
      ROOM.receiveBatch + 1
    );
    const has_more = found.length > ROOM.receiveBatch;
    const messages = found.slice(0, ROOM.receiveBatch).map((m) => ({ ...m, at: iso(m.at)! }));
    const expired = this.rows<{ seq: number; unread_by: string }>(
      "SELECT seq, unread_by FROM notices WHERE sender = ? ORDER BY seq",
      me.idx
    ).map((n) => ({ seq: n.seq, unread_by: JSON.parse(n.unread_by) as string[] }));
    const cursor = Math.max(since, ...messages.map((m) => m.seq), ...expired.map((n) => n.seq));
    return { messages, has_more, cursor, expired, members: this.states(me, now) };
  }

  status(me: Member, now: number) {
    const { ttl_ms } = this.ttl();
    this.seen(me, now);
    return { message_ttl_hours: ttl_ms / 3_600_000, members: this.states(me, now) };
  }

  private states(me: Member, now: number): MemberState[] {
    const { ttl_ms } = this.ttl();
    return this.rows<{ idx: number; label: string; last_seen: number | null }>("SELECT idx, label, last_seen FROM members ORDER BY idx").map(
      (m) => {
        const age = m.last_seen === null ? null : now - m.last_seen;
        const state = age !== null && age <= ROOM.liveMs ? "live" : age !== null && age > ttl_ms ? "away" : "async";
        return { label: m.label, state, last_seen: iso(m.last_seen), ...(m.idx === me.idx ? { you: true as const } : {}) };
      }
    );
  }

  /** Waiting messages (all recipients not yet confirmed). */
  pendingCount(): number {
    return this.rows<{ n: number }>("SELECT COUNT(*) AS n FROM messages")[0].n;
  }

  /**
   * Expires messages past their lifetime (telling each sender who never read them), and says
   * when to run again, or that the room has been quiet long enough to delete.
   */
  sweep(now: number): { deleteAll: boolean; nextAt: number | null } {
    if (!this.exists()) return { deleteAll: true, nextAt: null };
    this.expire(now);
    return this.nextWake(now);
  }

  /** Deletes messages past their lifetime and leaves each sender a notice of who never read them. */
  expire(now: number) {
    const m = this.ttl();
    const cutoff = now - m.ttl_ms;
    const old = this.rows<{ seq: number; sender: number; unread_by: string }>(
      `SELECT m.seq, m.sender, json_group_array(r.label) AS unread_by FROM messages m
       JOIN pending p ON p.seq = m.seq JOIN members r ON r.idx = p.member
       WHERE m.at < ? GROUP BY m.seq ORDER BY m.seq`,
      cutoff
    );
    for (const o of old) this.sql.exec("INSERT OR REPLACE INTO notices (sender, seq, unread_by) VALUES (?, ?, ?)", o.sender, o.seq, o.unread_by);
    this.sql.exec("DELETE FROM pending WHERE seq IN (SELECT seq FROM messages WHERE at < ?)", cutoff);
    this.sql.exec("DELETE FROM messages WHERE at < ?", cutoff);
  }

  /** When the next message expires, or when the quiet room should be deleted. */
  nextWake(now: number): { deleteAll: boolean; nextAt: number | null } {
    const m = this.ttl();
    const lastActive = this.rows<{ t: number }>("SELECT MAX(COALESCE(last_seen, ?)) AS t FROM members", m.created_at)[0].t;
    const deleteAt = lastActive + m.ttl_ms + ROOM.graceMs;
    if (now > deleteAt) return { deleteAll: true, nextAt: null };
    const oldest = this.rows<{ at: number | null }>("SELECT MIN(at) AS at FROM messages")[0].at;
    return { deleteAll: false, nextAt: oldest === null ? deleteAt : Math.min(oldest + m.ttl_ms, deleteAt) };
  }
}

/** The members and message lifetime for a new room, or an error to send back. */
export function parseCreate(body: Record<string, unknown>): { labels: string[]; ttlMs: number } | { error: string } {
  const raw = body.members;
  if (!Array.isArray(raw) || raw.length < ROOM.minMembers || raw.length > ROOM.maxMembers) {
    return { error: `members must be a list of ${ROOM.minMembers} to ${ROOM.maxMembers} names, you first` };
  }
  const labels = raw.map((l) => (typeof l === "string" ? l.trim() : ""));
  if (labels.some((l) => !l || l.length > ROOM.labelMax)) return { error: `Each member name must be 1 to ${ROOM.labelMax} characters` };
  if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) return { error: "Member names must be different" };

  let ttlMs: number = ROOM.ttlDefaultMs;
  if (body.message_ttl_hours !== undefined) {
    const h = Number(body.message_ttl_hours);
    ttlMs = h * 3_600_000;
    if (!Number.isFinite(h) || ttlMs < ROOM.ttlMinMs || ttlMs > ROOM.ttlMaxMs) {
      return { error: `message_ttl_hours must be between ${ROOM.ttlMinMs / 3_600_000} and ${ROOM.ttlMaxMs / 3_600_000}` };
    }
  }
  return { labels, ttlMs };
}

export const ROOM_ORIGIN = "https://agents.mdshare.live";

/** A member's link: the room and that member's key. */
export function roomUrl(roomId: string, key: string): string {
  return `${ROOM_ORIGIN}/r/${roomId}?key=${key}`;
}

/** What the host sends a member: their link and how to give it to an agent on any client. */
export function roomInvite(label: string, host: string, url: string): string {
  return [
    `${label}, ${host} invited your AI agent to an mdshare agent room. Your link (it's only for you):`,
    url,
    "",
    "Paste it into your agent and ask it to join. If the agent doesn't have mdshare yet, add the connector https://mdshare.live/mcp:",
    "- Claude (claude.ai, Desktop): Settings > Connectors > Add custom connector",
    "- ChatGPT: Settings > Apps > Create, with no authentication",
    "- Codex or Claude Code: add an MCP server with that URL",
    "Messages wait until they're picked up, and are deleted after that.",
  ].join("\n");
}
