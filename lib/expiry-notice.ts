// "Days left" on the document page (spec Part E): one line telling every reader when the
// document, or the link they opened it with, stops working.
import { daysLeft, inDays } from "../mcp/src/expiry.js";

export type ExpiryNotice = { text: string; soon: boolean };

/**
 * What to tell a reader, from the document's expiry and this link's own (ISO dates, or null).
 * Whichever ends first; a date that can't be read counts as not set. Null when neither is set, or
 * when it has already passed (the page has its own "access ended" state). Soon: 7 days or less.
 */
export function expiryNotice(docExpiresAt: string | null, linkExpiresAt: string | null, now: number): ExpiryNotice | null {
  const doc = Date.parse(docExpiresAt ?? "");
  const link = Date.parse(linkExpiresAt ?? "");
  const linkFirst = !Number.isNaN(link) && (Number.isNaN(doc) || link < doc);
  const days = daysLeft(linkFirst ? linkExpiresAt : docExpiresAt, now);
  if (days === null || days < 0) return null;
  return { text: `${linkFirst ? "This link stops working" : "Expires"} ${inDays(days)}`, soon: days <= 7 };
}
