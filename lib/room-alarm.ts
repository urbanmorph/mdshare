// The room's alarm: expires messages, saves the recording, writes the usage counts, deletes a room
// that has been quiet long enough, and sets itself again. Kept out of the Durable Object class
// (worker/agent-room.ts) so it runs under node --test, like lib/room-api.ts.
//
// Two rules shape it:
// - A thrown alarm is retried a few times and then dropped, and a room with no alarm expires
//   nothing. So a step that can fail (the save, the stats write) is caught here, and the alarm
//   always ends by setting the next one. Only setAlarm itself may throw: then Cloudflare runs the
//   alarm again, which is what we want.
// - Other requests run while the alarm waits. After every wait the room is asked for again
//   (a close replaces it), and a room that is gone ends the alarm quietly.
import type { Room } from "./room.ts";

export type AlarmEffects = {
  /** The room as it is now: closing a room replaces the object, so never keep one across a wait. */
  room(): Room;
  /** A live connection's last keep-alive counts as its member checking in. */
  syncSockets(): void;
  /** Hands the room's new events to live connections, lowest number first. */
  pushEvents(): void;
  /** Deletes from R2 the files the room let go of. */
  emptyTrash(roomId: string): Promise<void>;
  /** Deletes everything: the room was quiet long enough. */
  wipe(): Promise<void>;
  /** Tells the live connections of these senders that a message of theirs expired unread. */
  tellExpired(senders: number[]): void;
  /** Writes the usage counts to the stats table. */
  flushStats(): Promise<void>;
  /** One save run of the recording (lib/room-recorder.ts), bounded in time. False if a run was already
   *  going on, or this one is still going on when the wait ended: the next alarm must then not come at once. */
  save(now: number): Promise<boolean | void>;
  /** The time now, read again after the waits (they can take many seconds). Left out: the time the alarm began. */
  clock?(): number;
  /** Sets the next alarm; may throw only when no alarm could be set at all. */
  setAlarm(at: number): Promise<void>;
};

/** After a failure, the next try is at least this far away: an alarm a second later would spin. */
const RETRY_MS = 60_000;

export async function roomAlarm(fx: AlarmEffects, now: number): Promise<void> {
  fx.syncSockets();
  const first = fx.room();
  const roomId = first.exists() ? first.roomId() : "";
  const { deleteAll, expiredFor } = first.sweep(now);
  fx.pushEvents(); // in the turn they were made, before anything waits (lib/room.ts event)
  await fx.emptyTrash(roomId);
  if (deleteAll) return fx.wipe();
  if (!fx.room().exists()) return;
  fx.tellExpired(expiredFor);

  let failed = false;
  const quietly = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      failed = true;
      // the kind of error only: a message could carry text from a room
      console.error(`room alarm failed: ${what}`, { error: err instanceof Error ? err.name : typeof err });
    }
  };
  await quietly("recording save", async () => {
    // a save run that is still going: come back in a minute, not a second
    if ((await fx.save(now)) === false) failed = true;
  });
  if (!fx.room().exists()) return;
  fx.pushEvents(); // a save can stop the recording or start a new part: each tells the members
  if (fx.room().statsDue(now)) await quietly("stats", () => fx.flushStats());
  if (!fx.room().exists()) return;
  // after the flush, which moves the next wake-up past the counts; and by the time it is now, not the
  // time the alarm began: the waits above can take many seconds, and an alarm set in the past fires at once
  const after = fx.clock?.() ?? now;
  const next = fx.room().nextWake(after);
  // the room's delete time passed during the waits above: come back at once for it. Ending here with no
  // alarm would leave the room for ever
  const nextAt = next.deleteAll ? after : next.nextAt;
  if (nextAt !== null) await fx.setAlarm(Math.max(nextAt, after + (failed && !next.deleteAll ? RETRY_MS : 1000)));
}
