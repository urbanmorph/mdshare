-- Agent rooms keep everything in their own Durable Object (worker/agent-room.ts); D1 only counts them.
INSERT OR IGNORE INTO stats (key, value) VALUES ('rooms_created', 0);
