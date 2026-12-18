// Days left until an expiry (spec Part E): the tool replies, the command line, the hosted server
// (lib/hosted-mcp.ts) and the document page (lib/expiry-notice.ts) all count them here.

const DAY_MS = 86400_000;

/** Days left until `expiresAt` (an ISO date): the nearest whole day, so a fresh 12-day expiry reads 12;
 *  0 under 24 hours (never rounded up to a day); below 0 once past. Null when there is no expiry, or it
 *  can't be read. */
export function daysLeft(expiresAt, now = Date.now()) {
  const end = Date.parse(expiresAt ?? "");
  if (Number.isNaN(end)) return null;
  const ms = end - now;
  return ms < 0 ? Math.floor(ms / DAY_MS) : ms < DAY_MS ? 0 : Math.round(ms / DAY_MS);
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
