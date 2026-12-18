// Days left until an expiry (spec Part E): the tool replies, the command line, the hosted server
// (lib/hosted-mcp.ts) and the document page (lib/expiry-notice.ts) all count them here.

const DAY_MS = 86400_000;

/** Whole days left until `expiresAt` (an ISO date), rounded down: 0 under 24 hours, below 0 once past.
 *  Null when there is no expiry, or it can't be read. */
export function daysLeft(expiresAt, now = Date.now()) {
  const end = Date.parse(expiresAt ?? "");
  return Number.isNaN(end) ? null : Math.floor((end - now) / DAY_MS);
}

/** "today", "in 1 day", "in 12 days", or "expired" (below 0). */
export function inDays(days) {
  return days < 0 ? "expired" : days === 0 ? "today" : `in ${days} ${days === 1 ? "day" : "days"}`;
}

/** The timestamp as it was printed before, with the days left after it: "2027-03-17T10:00:00.000Z (in 12 days)". */
export function withDaysLeft(expiresAt, now = Date.now()) {
  const days = daysLeft(expiresAt, now);
  return days === null ? expiresAt : `${expiresAt} (${inDays(days)})`;
}
