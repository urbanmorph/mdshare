// The room's brief, checked after a call (spec B5). The Durable Object (worker/agent-room.ts) runs this
// after roomRequest has its response and before fetch returns. Kept out of the Durable Object class so it
// runs under node --test, like lib/room-alarm.ts.
//
// - It reads only when the `brief` switch is on, a brief is set, and its last read is 15 minutes old.
//   No alarm is ever set for it: an idle room is not woken to check its brief.
// - The read is marked before it starts, so calls ending together make one read.
// - The room is asked for again after the read (closing a room replaces it), and the result is applied
//   only if the brief is still the one that was read (Room.briefChecked).
// - A failure is logged by the error's name only (a message could carry a document's text or a key),
//   never fails the response in hand, and is tried again a minute later (not at once: with the
//   database down, every call would wait for it). The read has a time limit of 5 seconds.
import type { Room, BriefRead } from "./room.ts";
import { within } from "./within.ts";

/** The longest the read may take: the response in hand waits for it. Over it, it counts as failed. */
const CHECK_MS = 5_000;

export type BriefCheckEffects = {
  /** The room as it is now: closing a room replaces the object, so never keep one across a wait. */
  room(): Room;
  /** The brief's state now (lib/room-doc.ts briefState). */
  briefState(docId: string, linkId: string): Promise<BriefRead>;
  /** Hands the room's new events to live connections, lowest number first. */
  pushEvents(): void;
  /** The read's time limit (default 5 seconds; tests make it short). */
  limitMs?: number;
};

export async function briefAfterCall(fx: BriefCheckEffects, now: number): Promise<void> {
  try {
    await check(fx, now);
  } catch (err) {
    // never fails the response in hand
    console.error("room brief check failed", { error: err instanceof Error ? err.name : typeof err });
  }
}

async function check(fx: BriefCheckEffects, now: number): Promise<void> {
  const before = fx.room();
  if (!before.exists() || !before.briefDue(now)) return;
  const at = before.briefChecking(now);
  if (!at) return;
  let read: BriefRead;
  try {
    read = await within(fx.limitMs ?? CHECK_MS, fx.briefState(at.doc_id, at.link_id));
  } catch (err) {
    console.error("room brief check failed", { error: err instanceof Error ? err.name : typeof err });
    const room = fx.room();
    if (room.exists()) room.briefCheckFailed(at, now); // due again a minute from now
    return;
  }
  const room = fx.room();
  if (!room.exists()) return;
  room.briefChecked(read, at.doc_id, at.link_id, now);
  fx.pushEvents();
}
