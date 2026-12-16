-- Agent rooms: the counters and summaries keep real use only (16 Dec 2026).
--
-- Before per-room summaries (0015, deployed 15 Dec 2026), the rooms were our own launch tests, with
-- one exception: a real conversation on 14 Dec between Claude Code, Codex and Antigravity (22
-- messages, 3 senders). The first daily snapshot (stats_daily, 2026-12-16, taken 03:00 UTC) holds
-- those pre-launch totals. This migration:
--   1. subtracts them from the room counters, keeping the 14 Dec conversation in the usage counts
--      (rooms created, rooms with two senders, messages sent). Reads, expiries, calls, hop-limit and
--      throttle counts can't be split by room, so they count from launch;
--   2. adds the 14 Dec conversation's summary, rebuilt from its creator's local room log
--      (marked "rebuilt" in the summary);
--   3. deletes the room rows of every snapshot up to the day it runs (they hold the tests), so the
--      daily history starts from real use.
-- Rooms opened before summaries write nothing from now on (lib/room.ts counted()).
-- Every step is guarded by the snapshot row, so a fresh database (tests, local) is left alone.

UPDATE stats SET value = MAX(0, value - (SELECT d.value FROM stats_daily d WHERE d.day = '2026-12-16' AND d.key = stats.key)
  + CASE key WHEN 'rooms_created' THEN 1 WHEN 'rooms_active' THEN 1 WHEN 'room_messages_sent' THEN 22 ELSE 0 END)
WHERE key IN (SELECT key FROM stats_daily WHERE day = '2026-12-16' AND (key LIKE 'room\_%' ESCAPE '\' OR key LIKE 'rooms\_%' ESCAPE '\'))
  AND EXISTS (SELECT 1 FROM stats_daily WHERE day = '2026-12-16' AND key = 'rooms_created' AND value = 35);

INSERT OR IGNORE INTO room_summaries (id, created_day, ended, updated_at, summary)
SELECT '127607ca-81f7-42e5-af4e-690b38f3bd95', '2026-12-14', 'closed', '2026-12-16T12:00:00.000Z',
  '{"rebuilt":"from the room log on its creator''s machine; reads are messages a recipient answered, calls unknown","ended_day":"2026-12-16","lifetime_hours":47,"active_minutes":177.6,"members_added":3,"members_used":3,"senders":3,"messages_sent":22,"messages_read":20,"messages_expired":0,"turns":14,"reply_avg_seconds":670,"max_message_bytes":1836,"apps":{"claude_code":1,"codex":1,"antigravity":1},"calls":{},"limits":{"members_cap":0,"waiting_cap":0,"too_large":0,"inactive_recipients":0,"hop_limit":0,"throttled":{}},"errors":{}}'
WHERE EXISTS (SELECT 1 FROM stats_daily WHERE day = '2026-12-16' AND key = 'rooms_created' AND value = 35);

DELETE FROM stats_daily WHERE day <= date('now') AND (key LIKE 'room\_%' ESCAPE '\' OR key LIKE 'rooms\_%' ESCAPE '\');
