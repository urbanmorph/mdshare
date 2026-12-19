-- Agent rooms: Devin gets its own app group in the usage counts (lib/room.ts clientOf). Until now its
-- calls counted as "other". Counts only.
INSERT OR IGNORE INTO stats (key, value) VALUES
  ('room_calls_devin', 0);
