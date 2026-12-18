// What the public route (src/pages/api/rooms/[id]/[action].ts) forwards of a message's body: only the
// fields a message takes, so nothing else a caller adds reaches the room. Kept here, out of the route,
// so a test can run it against the room itself (lib/room-bodies.test.ts).

/** A message's body, as the room gets it. Anything that isn't a plain JSON object goes on exactly as it
 *  came, so the room answers it as it always has. `result_for` only where tasks are switched on: elsewhere
 *  it never reaches the room. */
export function sendBody(text: string, tasksOn: boolean): string {
  let b: unknown;
  try {
    b = JSON.parse(text);
  } catch {
    return text;
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return text;
  const m = b as Record<string, unknown>;
  return JSON.stringify({
    text: m.text,
    to: m.to,
    human: m.human,
    file_id: m.file_id,
    ...(tasksOn ? { result_for: m.result_for } : {}),
  });
}
