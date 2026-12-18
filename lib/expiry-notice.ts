// "Days left" on the document page (spec Part E): one line telling every reader when the
// document, or the link they opened it with, stops working.
import { daysLeft, inDays } from "../mcp/src/expiry.js";

/** `short` is the same notice in fewer words, for phones ("Link ends in 3 days"). */
export type ExpiryNotice = { text: string; short: string; soon: boolean };

/**
 * What to tell a reader, from the document's expiry and this link's own (ISO dates, or null).
 * Whichever ends first; a date that can't be read counts as not set. Days are the nearest whole day. Null when neither is set, or
 * when it has already passed (the page has its own "access ended" state). Soon: 7 days or less.
 */
export function expiryNotice(docExpiresAt: string | null, linkExpiresAt: string | null, now: number): ExpiryNotice | null {
  const doc = Date.parse(docExpiresAt ?? "");
  const link = Date.parse(linkExpiresAt ?? "");
  const linkFirst = !Number.isNaN(link) && (Number.isNaN(doc) || link < doc);
  const days = daysLeft(linkFirst ? linkExpiresAt : docExpiresAt, now);
  if (days === null || days < 0) return null;
  const when = inDays(days);
  return linkFirst
    ? { text: `This link stops working ${when}`, short: `Link ends ${when}`, soon: days <= 7 }
    : { text: `Expires ${when}`, short: `Expires ${when}`, soon: days <= 7 };
}
