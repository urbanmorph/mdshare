-- Agent rooms: two more groups for the usage counts (lib/room.ts callerOf): calls from mdshare's own
-- command line, and calls from someone's own program straight to the room's address. Both counted as
-- "other" until now. Counts only.
INSERT OR IGNORE INTO stats (key, value) VALUES
  ('room_calls_cli', 0),
  ('room_calls_direct', 0);
