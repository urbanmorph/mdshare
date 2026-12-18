// The saver for a room's recording (spec B6): it moves the entries waiting in the room's outbox
// into the transcript document, exactly once each.
//
// The room's own steps are synchronous (lib/room.ts: saveDecide, saveSettled, partCreated,
// saveBatch, saveWritten, saveFailed) and each checks that the recording it started for is still
// the one that is on. This file only waits: between two of those steps, on the database. So the
// rules of lib/room-api.ts hold here too: after every wait, the room is asked again (getRoom, never
// a saved Room: closing a room replaces the object), and whatever it says now is what happens.
//
// Like lib/room-api.ts it has no Worker in it: the database is passed in, so tests can pause and
// break each step.
import type { Room, PartPlan, PartDoc, Stored } from "./room.ts";

/** What the saver needs from the database (lib/room-parts.ts gives the real ones). */
export type RecorderDeps = {
  /** A transcript part's document by id; null if the row is gone. */
  readPart(docId: string): Promise<PartDoc | null>;
  /** Saves `raw` over `current` through mdshare's own save path, keeping no version copy. */
  commit(docId: string, current: { content: string; content_hash: string }, raw: string): Promise<({ status: "updated" } & Stored) | { status: "conflict" | "gone" | "rejected" }>;
  /** Creates a part's document and its view link from the ids in the plan. Calling it again with the same plan changes nothing and gives the same answer. */
  createPart(plan: PartPlan): Promise<Stored>;
  /** Deletes these parts' documents. */
  deleteParts(docIds: string[]): Promise<void>;
};

/** The longest one database step may take. A step that takes longer counts as failed, so a run always
 *  ends; if its write lands after all, the next run finds out (the unknown save is settled first). */
export const STEP_MS = 15_000;

/** `run`, or a rejection once `ms` have passed. */
function within<T>(ms: number, run: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("the database step took too long")), ms)));
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}

export class Recorder {
  private getRoom: () => Room;
  private deps: RecorderDeps;
  private pushEvents: () => void;
  private stepMs: number;
  private running: Promise<void> | null = null;

  /** `pushEvents` hands the room's new events to live connections; it is called after every step that can make one. */
  constructor(getRoom: () => Room, deps: RecorderDeps, pushEvents: () => void = () => {}, stepMs = STEP_MS) {
    this.getRoom = getRoom;
    this.pushEvents = pushEvents;
    this.stepMs = stepMs;
    // every database step is bounded in time
    this.deps = {
      readPart: (id) => within(stepMs, deps.readPart(id)),
      commit: (id, current, raw) => within(stepMs, deps.commit(id, current, raw)),
      createPart: (plan) => within(stepMs, deps.createPart(plan)),
      deleteParts: (ids) => within(stepMs, deps.deleteParts(ids)),
    };
  }

  /** Whether a save run is going on now. */
  get busy(): boolean {
    return this.running !== null;
  }

  createPart(plan: PartPlan): Promise<Stored> {
    return this.deps.createPart(plan);
  }

  deleteParts(docIds: string[]): Promise<void> {
    return this.deps.deleteParts(docIds);
  }

  /**
   * One save run. It never rejects. One runs at a time: without `force`, a call made while one is
   * running does nothing; with `force` (a stop, a close), it waits for the running one and then
   * runs its own, so what waited at that moment is saved.
   */
  flush(now: number, force = false): Promise<void> {
    if (this.running && !force) return Promise.resolve();
    const before = this.running ?? Promise.resolve();
    const mine = before.then(() => this.run(now, force));
    this.running = mine;
    void mine.finally(() => {
      if (this.running === mine) this.running = null;
    });
    return mine;
  }

  /** The room's step, then its events pushed, in one turn. */
  private step<T>(run: (room: Room) => T): T {
    try {
      return run(this.getRoom());
    } finally {
      this.pushEvents();
    }
  }

  private async run(now: number, force: boolean): Promise<void> {
    let saves = 0;
    // each round is one database step; three saves at most, then the next alarm takes over
    for (let round = 0; round < 10 && saves < 3; round++) {
      let next: ReturnType<Room["saveDecide"]>;
      try {
        next = this.step((room) => room.saveDecide(now, force));
      } catch (err) {
        console.error("room recording: deciding failed", { error: err instanceof Error ? err.name : typeof err });
        return;
      }
      if (next.do === "nothing") return;
      const { gen } = next;
      try {
        if (next.do === "settle") {
          const doc = await this.deps.readPart(next.doc_id);
          this.step((room) => room.saveSettled(gen, doc, now));
        } else if (next.do === "part") {
          const plan = next.plan;
          const stored = await this.deps.createPart(plan);
          this.step((room) => room.partCreated(gen, plan, stored, now));
        } else {
          const docId = next.doc_id;
          const doc = await this.deps.readPart(docId);
          const batch = this.step((room) => room.saveBatch(gen, doc, now));
          if (!batch || !doc) continue; // it stopped, or a new part must come first: decide again
          const result = await this.deps.commit(docId, doc, batch.raw);
          this.step((room) => room.saveWritten(gen, result, now));
          saves++;
        }
      } catch (err) {
        // never the message: it could carry text from the transcript
        console.error("room recording: a save step failed", { step: next.do, error: err instanceof Error ? err.name : typeof err });
        try {
          this.step((room) => room.saveFailed(gen, now));
        } catch {
          // the room is gone
        }
        return; // the next try is the alarm's, at the retry time
      }
    }
  }
}
