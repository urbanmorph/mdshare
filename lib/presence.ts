/**
 * In-memory presence tracker with heartbeat model (per Worker isolate).
 * An entry counts as a viewer only while its last heartbeat is younger than the expiry; a sweep
 * of every document runs at most once per cleanup interval, so memory doesn't grow; and each
 * document keeps at most `maxSessions`, dropping the oldest, so one key can't fill memory with
 * made-up session ids.
 */

export const PRESENCE = { expiryMs: 45_000, cleanupMs: 10_000, maxSessions: 50 } as const;

interface PresenceEntry {
  name: string;
  lastSeen: number;
}

const store = new Map<string, Map<string, PresenceEntry>>();
let lastCleanup = 0;

function sweep(now: number) {
  if (now - lastCleanup < PRESENCE.cleanupMs) return;
  lastCleanup = now;
  for (const [docId, doc] of store) {
    for (const [sessionId, entry] of doc) {
      if (now - entry.lastSeen > PRESENCE.expiryMs) doc.delete(sessionId);
    }
    if (doc.size === 0) store.delete(docId);
  }
}

export function heartbeat(docId: string, sessionId: string, name: string, now = Date.now()) {
  let doc = store.get(docId);
  if (!doc) store.set(docId, (doc = new Map()));
  doc.delete(sessionId); // re-insert, so the map's order is oldest heartbeat first
  doc.set(sessionId, { name, lastSeen: now });
  while (doc.size > PRESENCE.maxSessions) doc.delete(doc.keys().next().value!);
  sweep(now);
}

export function getPresence(docId: string, now = Date.now()): { name: string }[] {
  sweep(now);
  const doc = store.get(docId);
  if (!doc) return [];
  const seen = new Set<string>();
  const result: { name: string }[] = [];
  for (const entry of doc.values()) {
    if (now - entry.lastSeen > PRESENCE.expiryMs || seen.has(entry.name)) continue;
    seen.add(entry.name);
    result.push({ name: entry.name });
  }
  return result;
}

/** Sessions held in memory, across all documents (for tests). */
export function presenceSize(): number {
  let n = 0;
  for (const doc of store.values()) n += doc.size;
  return n;
}
