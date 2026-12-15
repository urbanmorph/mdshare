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

/** The live sessions of a document: [sessionId, name], oldest heartbeat first. */
function live(docId: string, now: number): [string, string][] {
  sweep(now);
  const doc = store.get(docId);
  if (!doc) return [];
  return [...doc].filter(([, e]) => now - e.lastSeen <= PRESENCE.expiryMs).map(([id, e]) => [id, e.name]);
}

/** Who is viewing, one entry per name (the presence API for agents). */
export function getPresence(docId: string, now = Date.now()): { name: string }[] {
  return [...new Set(live(docId, now).map(([, name]) => name))].map((name) => ({ name }));
}

/** Who else is viewing, for the reader in `sessionId`: names (a real name before "Anonymous") and
 *  the number of other sessions, so two anonymous readers still see each other. */
export function othersPresent(docId: string, sessionId: string, now = Date.now()): { names: string[]; count: number } {
  const others = live(docId, now).filter(([id]) => id !== sessionId);
  const names = [...new Set(others.map(([, name]) => name))].sort((a, b) => Number(a === "Anonymous") - Number(b === "Anonymous"));
  return { names, count: others.length };
}

/** Sessions held in memory, across all documents (for tests). */
export function presenceSize(): number {
  let n = 0;
  for (const doc of store.values()) n += doc.size;
  return n;
}
