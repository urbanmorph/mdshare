-- One anonymous summary per agent room (lib/room.ts summary), written by the room's Durable
-- Object: no room id, member names, links, keys or message text. Deleted a year after its last
-- update (lib/cleanup.ts).
CREATE TABLE IF NOT EXISTS room_summaries (
  id TEXT PRIMARY KEY,       -- random, not the room's id
  created_day TEXT NOT NULL, -- YYYY-MM-DD
  ended TEXT,                -- 'closed' or 'expired'; NULL while the room is open
  updated_at TEXT NOT NULL,  -- ISO time of the last write
  summary TEXT NOT NULL      -- JSON: the rest of the summary
);
CREATE INDEX IF NOT EXISTS room_summaries_updated ON room_summaries (updated_at);

-- The totals in stats, one row per day (lib/cleanup.ts), so usage can be seen over time.
CREATE TABLE IF NOT EXISTS stats_daily (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (day, key)
);

-- Two more app groups for room calls (lib/room.ts CLIENTS).
INSERT OR IGNORE INTO stats (key, value) VALUES ('room_calls_claude_code', 0), ('room_calls_vscode', 0);
