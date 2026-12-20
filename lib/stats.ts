import { CLIENTS, type Client, type RoomSummary } from "./room.ts";
/**
 * Increment a cumulative stat counter.
 * These survive document deletion — they're lifetime totals.
 */
export async function incrementStat(db: D1Database, key: string, amount = 1) {
  await incrementStatStatement(db, key, amount).run();
}

/** The increment as a statement, to ride in a db.batch with the write it counts. */
export function incrementStatStatement(db: D1Database, key: string, amount = 1): D1PreparedStatement {
  return db.prepare("UPDATE stats SET value = value + ? WHERE key = ?").bind(amount, key);
}

/** Writes a room's anonymous summary (lib/room.ts summary): one row per room, updated in place. */
export function roomSummaryStatement(db: D1Database, s: RoomSummary, now: number): D1PreparedStatement {
  const { id, created_day, ended, ...rest } = s;
  return db
    .prepare(
      `INSERT INTO room_summaries (id, created_day, ended, updated_at, summary) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET ended = excluded.ended, updated_at = excluded.updated_at, summary = excluded.summary`
    )
    .bind(id, created_day, ended, new Date(now).toISOString(), JSON.stringify(rest));
}

type RoomStats = {
  created: number;
  active: number;
  messages: { sent: number; confirmed: number; expired: number };
  /** share of finished messages that were confirmed before they expired (PRD §11); null before any */
  delivery_rate: number | null;
  hop_limit_trips: number;
  throttled_calls: number;
  /** rooms where 2 or more people's agents sent messages, from room_summaries (kept a year) */
  conversations: number;
  /** turns (each change of sender) in those rooms */
  replies: number;
  /** files sent with a message, and saves of them (lib/room.ts) */
  files: { sent: number; saved: number };
  /** room calls by app group (lib/room.ts CLIENTS) */
  calls_by_app: Record<Client, number>;
};

export async function getStats(db: D1Database): Promise<{
  documents_created: number;
  documents_shared: number;
  comments_posted: number;
  collaborators: number;
  rooms: RoomStats;
}> {
  const [rows, talk] = await db.batch<Record<string, number>>([
    db.prepare("SELECT key, value FROM stats"),
    db.prepare(
      `SELECT COUNT(*) AS conversations, COALESCE(SUM(json_extract(summary, '$.turns')), 0) AS replies
       FROM room_summaries WHERE json_extract(summary, '$.senders') >= 2`
    ),
  ]);
  const v = Object.fromEntries((rows.results || []).map((r) => [r.key, r.value])) as Record<string, number>;
  const t = talk.results?.[0];
  const n = (k: string) => v[k] ?? 0;
  const confirmed = n("room_messages_confirmed");
  const expired = n("room_messages_expired");
  return {
    documents_created: n("documents_created"),
    documents_shared: n("documents_shared"),
    comments_posted: n("comments_posted"),
    collaborators: n("collaborators"),
    rooms: {
      created: n("rooms_created"),
      active: n("rooms_active"),
      messages: { sent: n("room_messages_sent"), confirmed, expired },
      delivery_rate: confirmed + expired ? Math.round((confirmed / (confirmed + expired)) * 1000) / 1000 : null,
      hop_limit_trips: n("room_hop_limit"),
      throttled_calls: n("room_throttled"),
      conversations: t?.conversations ?? 0,
      replies: t?.replies ?? 0,
      files: { sent: n("room_files_sent"), saved: n("room_files_saved") },
      calls_by_app: Object.fromEntries(CLIENTS.map((c) => [c, n(`room_calls_${c}`)])) as Record<Client, number>,
    },
  };
}
