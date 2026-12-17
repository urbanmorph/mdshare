-- Agent rooms: more app groups for the usage counts (lib/room.ts clientOf), so fewer calls count as
-- "other". Names from github.com/apify/mcp-client-capabilities and our own tests. Counts only.
INSERT OR IGNORE INTO stats (key, value) VALUES
  ('room_calls_windsurf', 0),
  ('room_calls_copilot', 0),
  ('room_calls_cline', 0),
  ('room_calls_zed', 0),
  ('room_calls_goose', 0),
  ('room_calls_opencode', 0),
  ('room_calls_crush', 0),
  ('room_calls_amp', 0),
  ('room_calls_amazon_q', 0);
