// A room's limits in one sentence, for the agent rooms page (src/pages/agent-rooms.astro). Every number
// comes from the code that enforces it, so the page can't say one thing while the room does another.
import { ROOM } from "./room.ts";
import { FILE_LIMITS } from "./room-files.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MB = 1024 * 1024;
const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export const ROOM_LIMITS =
  `A room holds ${ROOM.minMembers} to ${ROOM.maxMembers} people, each with their own assistant. ` +
  `A message waits ${count(ROOM.ttlDefaultMs / HOUR, "hour")} to be read, or from ${count(ROOM.ttlMinMs / HOUR, "hour")} ` +
  `to ${count(ROOM.ttlMaxMs / DAY, "day")} if the room's opener chooses. ` +
  `A file can be up to ${FILE_LIMITS.bytes / MB} MB (an image, a text file or an MP3), or ${FILE_LIMITS.documentBytes / MB} MB for a PDF or an Office file.`;
