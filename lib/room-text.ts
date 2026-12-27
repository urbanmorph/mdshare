// Text the room writes and parses with no room state: summaries, names, links (lib/room.ts).
// Pure functions: no waiting, and nothing from lib/room.ts at run time (only its types).
import type { RoomFeatures } from "./room-features.ts";
import type { MemberState, WaitingFiles } from "./room.ts";

/** Names the room itself speaks under, so no new member may take them (with the `managers` switch). */
const RESERVED_NAMES = new Set(["room", "mdshare"]);

export const ago = (ms: number) => (ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 3_600_000)} h`);

/** Someone who hasn't read the room yet: the creator made it, so they haven't "not joined". */
export const notYet = (m: MemberState) => (m.creator ? "hasn't checked the room yet" : "hasn't joined yet");

/** H4: one line on who is listening, and which of your messages expired unread. */
export function roomSummary(members: MemberState[], expired: { seq: number; unread_by: string[] }[], ttlMs: number, now: number): string {
  const others = members
    .filter((m) => !m.you)
    .map((m) => {
      if (m.state === "live") return `${m.label} is listening now`;
      if (m.last_seen === null) return `${m.label} ${notYet(m)}`;
      const seen = now - Date.parse(m.last_seen);
      return m.state === "away" ? `${m.label} hasn't checked in for ${ago(seen)}` : `${m.label} was last seen ${ago(seen)} ago`;
    });
  const lost = expired.map((e) => `your message ${e.seq} expired unread by ${e.unread_by.join(", ")}`);
  return whoRuns(members) + [...others, ...lost].join("; ") + `. Messages wait ${ago(ttlMs)}.`;
}

/** The summary's first sentence: who can change the room. With the `managers` switch (the members
 *  then carry `owner`), it speaks of the owner and managers; otherwise of the creator, as it always has. */
function whoRuns(members: MemberState[]): string {
  const creator = members.find((m) => m.creator);
  if (!creator) return "";
  if (!creator.owner) {
    return creator.you
      ? "You created this room, so you can add or remove members, set its document, or close it. "
      : `${creator.label} created this room. `;
  }
  if (creator.you) return "You own this room, so you can add or remove members, set its document, make managers, hand it over, or close it. ";
  const me = members.find((m) => m.you);
  return me?.manager
    ? `You are a manager of this room, so you can add or remove members and set its document. ${creator.label} owns it. `
    : `${creator.label} owns this room. `;
}

/** Why a name is kept for the room itself, or null. Checked for new members and rooms, with the `managers` switch. */
/** Whether the room itself writes to its members (room events, as "room") with these switches: every
 *  feature but `limits` makes some. Then no member may carry the room's own names. */
export const speaks = (features: RoomFeatures): boolean => ["managers", "brief", "recording", "tasks", "away", "names"].some((f) => features.has(f as "managers"));

export function reservedError(name: string): string | null {
  // as a reader would see it: full-width letters folded, invisible characters and spaces dropped
  const seen = name.normalize("NFKC").replace(/[\p{Cf}\s]/gu, "").toLowerCase();
  return RESERVED_NAMES.has(seen) ? `A member can't be called "${name}": the room itself speaks under that name` : null;
}

export const ROOM_ORIGIN = "https://agents.mdshare.live";

/** A member's link: the room and that member's key. */
export function roomUrl(roomId: string, key: string): string {
  return `${ROOM_ORIGIN}/r/${roomId}?key=${key}`;
}

/** The files a room is holding, in a sentence or three; nothing when it holds none. */
export function waitingNote(w: WaitingFiles | null): string {
  if (!w) return "";
  const unsaved = w.not_saved_by.length ? ` Not saved yet by: ${w.not_saved_by.join(", ")}.` : "";
  const unsent = w.not_sent ? ` ${w.not_sent} uploaded but not sent.` : "";
  return ` ${w.count} of ${w.max} files ${w.count === 1 ? "is" : "are"} waiting (${w.mb} of ${w.max_mb} MB).${unsaved}${unsent}`;
}
