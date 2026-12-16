// R9: a room may point to one mdshare document. Its link must be a share link (view, comment or
// edit) that opens a document now, and isn't under review; admin links are refused by
// parseDocLink before this runs.
import { resolveAccess, isExpired, underReview } from "./permissions.ts";
import { parseDocLink } from "./room.ts";

/** The link, tidied, if it opens a live document; otherwise why not. */
export async function checkDocLink(db: D1Database, link: unknown): Promise<{ url: string } | { error: string }> {
  const doc = parseDocLink(link);
  if ("error" in doc) return doc;
  const access = await resolveAccess(db, doc.key, doc.id);
  if (!access || isExpired(access.docExpiresAt)) return { error: "That document link doesn't open a document: it may be revoked, expired or mistyped" };
  if (underReview(access.docHiddenAt, access.permission)) return { error: "That document is under review: readers reported it" };
  return { url: doc.url };
}
