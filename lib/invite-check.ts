import { roomStub } from "./room-stub";
import { ROOM_ID, MEMBER_KEY } from "./room";
import { rateLimit } from "./request";

/**
 * Whether a room invite link opens its room, for the invite page. The room answers yes or no and
 * records nothing (lib/room-api.ts "check"), and the key is used for this one question, never
 * stored or logged. A wrong key and a closed room get the same answer, so the page can't be used
 * to learn which rooms exist.
 *
 * true: it opens. false: it doesn't (closed, deleted, removed, mistyped). null: no answer
 * (throttled, or the room didn't reply): the page then shows the invite, as before.
 */
export async function inviteOpens(request: Request, roomId: string, key: string): Promise<boolean | null> {
  if (!ROOM_ID.test(roomId) || !MEMBER_KEY.test(key)) return false;
  if (rateLimit(request, "invite-check", { max: 60, windowSec: 60 })) return null;
  try {
    const res = await roomStub(roomId).fetch("https://room/check", { headers: { "x-room-key": key } });
    return res.ok ? true : res.status === 404 ? false : null;
  } catch {
    return null;
  }
}
