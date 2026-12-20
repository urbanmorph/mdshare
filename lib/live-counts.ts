// The site's live numbers (/api/stats) on the static pages; src/components/LiveCounts.astro fetches them.
// A page marks where they go, with a fallback in the text that shows until a count arrives:
//   <span data-doc-count>4K+</span>          documents made (documents_created)
//   <span data-comment-count>500+</span>     comments posted (comments_posted)
//   <span data-message-count>200+</span>     room messages sent (rooms.messages.sent)
//   <span data-file-count>30+</span>         files sent in rooms (rooms.files.sent)
//   <li data-rooms-opened hidden> ... <span data-n="rooms">     rooms opened, shown from the baseline (lib/room-proof.ts)
//   <p data-room-proof hidden> ... <strong data-n="conversations"> ... <strong data-n="replies">
//     conversations between assistants, shown from the baseline
import { compactCount } from "./compact-count.ts";
import { roomProof, roomsOpened } from "./room-proof.ts";

type Stats = {
  documents_created?: unknown;
  comments_posted?: unknown;
  rooms?: {
    created?: unknown;
    conversations?: unknown;
    replies?: unknown;
    messages?: { sent?: unknown } | null;
    files?: { sent?: unknown } | null;
  } | null;
};

const COUNTS: [string, (s: Stats) => unknown][] = [
  ["data-doc-count", (s) => s.documents_created],
  ["data-comment-count", (s) => s.comments_posted],
  ["data-message-count", (s) => s.rooms?.messages?.sent],
  ["data-file-count", (s) => s.rooms?.files?.sent],
];
const MARKS = [...COUNTS.map(([attr]) => `[${attr}]`), "[data-rooms-opened]", "[data-room-proof]"].join(", ");

const SCALE: Record<string, number> = { "": 1, K: 1e3, M: 1e6 };

/** The number a fallback such as "4K+" or "200+" claims: 4000, 200. 0 when it claims none. */
export function fallbackFloor(text: string): number {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)([KM]?)\+?$/);
  return m ? Math.round(Number(m[1]) * SCALE[m[2]]) : 0;
}

/** A live count as the page shows it, or null to keep the fallback: under 10 the number says nothing yet,
 *  and below the fallback's own number it would look like the site shrank. */
export function liveFigure(count: unknown, fallback: string): string | null {
  if (typeof count !== "number" || !Number.isFinite(count)) return null;
  return count >= Math.max(10, fallbackFloor(fallback)) ? compactCount(count) : null;
}

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** Whether the page has anything to fill: a page without makes no request. */
export const wantsCounts = (root: ParentNode): boolean => root.querySelector(MARKS) !== null;

/** Fills the page's marks from the /api/stats answer. Anything missing or odd leaves the page as it is. */
export function fillCounts(root: ParentNode, answer: unknown): void {
  if (!answer || typeof answer !== "object") return;
  const s = answer as Stats;
  for (const [attr, pick] of COUNTS) {
    for (const el of root.querySelectorAll<HTMLElement>(`[${attr}]`)) {
      const text = liveFigure(pick(s), el.textContent ?? "");
      if (text) el.textContent = text;
    }
  }
  const r = s.rooms;
  if (!r) return;
  const opened = root.querySelector<HTMLElement>("[data-rooms-opened]");
  const rooms = opened && isCount(r.created) ? roomsOpened({ created: r.created }) : null;
  if (opened && rooms) {
    for (const n of opened.querySelectorAll<HTMLElement>("[data-n]")) n.textContent = rooms;
    opened.hidden = false;
  }
  const line = root.querySelector<HTMLElement>("[data-room-proof]");
  const proof = line && isCount(r.conversations) && isCount(r.replies) ? roomProof({ conversations: r.conversations, replies: r.replies }) : null;
  if (line && proof) {
    for (const n of line.querySelectorAll<HTMLElement>("[data-n]")) n.textContent = proof[n.dataset.n as keyof typeof proof];
    line.hidden = false;
  }
}
