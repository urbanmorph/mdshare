-- Two more apps in the agent rooms' per-app call counts (lib/room.ts ROOM_STATS, clientOf).
INSERT OR IGNORE INTO stats (key, value) VALUES
  ('room_calls_antigravity', 0),
  ('room_calls_gemini', 0);
