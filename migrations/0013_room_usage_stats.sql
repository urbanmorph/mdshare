-- Agent rooms' usage counts (no content), sent by each room's Durable Object (lib/room.ts ROOM_STATS).
INSERT OR IGNORE INTO stats (key, value) VALUES
  ('room_messages_sent', 0),
  ('room_messages_confirmed', 0),
  ('room_messages_expired', 0),
  ('rooms_active', 0),
  ('room_hop_limit', 0),
  ('room_throttled', 0),
  ('room_calls_claude', 0),
  ('room_calls_chatgpt', 0),
  ('room_calls_codex', 0),
  ('room_calls_cursor', 0),
  ('room_calls_other', 0);
