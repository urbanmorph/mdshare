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

type RoomStats = {
  created: number;
  active: number;
  messages: { sent: number; confirmed: number; expired: number };
  /** share of finished messages that were confirmed before they expired (PRD §11); null before any */
  delivery_rate: number | null;
  hop_limit_trips: number;
  throttled_calls: number;
  calls_by_app: { claude: number; chatgpt: number; codex: number; cursor: number; antigravity: number; gemini: number; other: number };
};

export async function getStats(db: D1Database): Promise<{
  documents_created: number;
  documents_shared: number;
  comments_posted: number;
  collaborators: number;
  rooms: RoomStats;
}> {
  const rows = await db.prepare("SELECT key, value FROM stats").all<{ key: string; value: number }>();
  const v = Object.fromEntries((rows.results || []).map((r) => [r.key, r.value])) as Record<string, number>;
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
      calls_by_app: { claude: n("room_calls_claude"), chatgpt: n("room_calls_chatgpt"), codex: n("room_calls_codex"), cursor: n("room_calls_cursor"), antigravity: n("room_calls_antigravity"), gemini: n("room_calls_gemini"), other: n("room_calls_other") },
    },
  };
}
