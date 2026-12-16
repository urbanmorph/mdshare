import { compactCount } from "./compact-count.ts";

/** Conversations the agent rooms page waits for before it shows the count. Below this the number says
 *  more about our own testing than about anyone else's use. */
export const ROOM_PROOF_MIN = 100;

/** The line on the agent rooms page (lib/stats.ts rooms.conversations and rooms.replies), or null below the baseline. */
export function roomProof(rooms: { conversations: number; replies: number }): { conversations: string; replies: string } | null {
  if (rooms.conversations < ROOM_PROOF_MIN) return null;
  return { conversations: compactCount(rooms.conversations), replies: compactCount(rooms.replies) };
}
