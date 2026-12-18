import { roomStub } from "./room-stub";
import { ROOM_ID, MEMBER_KEY } from "./room";
import { rateLimit } from "./request";

/**
 * What a room invite link's page may know: whether the link opens its room, and whether that room is
 * being recorded now (only with the `recording` switch on), so the person is told before they join.
 * The room answers and records nothing (lib/room-api.ts "check"), and the key is used for this one
 * question, never stored or logged. A wrong key and a closed room get the same answer, so the page
 * can't be used to learn which rooms exist.
 *
 * opens true: it opens. false: it doesn't (closed, deleted, removed, mistyped). null: no answer
 * (throttled, or the room didn't reply): the page then shows the invite, as before.
 */
export async function inviteCheck(request: Request, roomId: string, key: string): Promise<{ opens: boolean | null; recording: boolean }> {
  if (!ROOM_ID.test(roomId) || !MEMBER_KEY.test(key)) return { opens: false, recording: false };
  if (rateLimit(request, "invite-check", { max: 60, windowSec: 60 })) return { opens: null, recording: false };
  try {
    const res = await roomStub(roomId).fetch("https://room/check", { headers: { "x-room-key": key } });
    if (!res.ok) return { opens: res.status === 404 ? false : null, recording: false };
    const data = (await res.json().catch(() => ({}))) as { recording?: unknown };
    return { opens: true, recording: data.recording === true };
  } catch {
    return { opens: null, recording: false };
  }
}

/** Whether a room invite link opens its room: inviteCheck's first answer. */
export async function inviteOpens(request: Request, roomId: string, key: string): Promise<boolean | null> {
  return (await inviteCheck(request, roomId, key)).opens;
}
