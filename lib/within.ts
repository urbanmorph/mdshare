// A time limit on a wait: the recording's saver (lib/room-recorder.ts) and the room's brief
// (lib/room-api.ts, lib/room-brief.ts) use it, so a database step that never answers can't hold a
// room's request or run for as long as the platform allows.

/** `run`, or a rejection once `ms` have passed. A late answer is ignored: nothing waits for it any more. */
export function within<T>(ms: number, run: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("the database step took too long")), ms)));
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}
