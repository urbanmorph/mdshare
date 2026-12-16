-- Files in agent rooms (lib/room-files.ts, lib/room.ts): how many were sent and saved. Counts only.
INSERT OR IGNORE INTO stats (key, value) VALUES
  ('room_files_sent', 0),
  ('room_files_saved', 0);
