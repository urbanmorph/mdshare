// R9: a room may point to one mdshare document. Its link must be a share link (view, comment or
// edit) that opens a document now, and isn't under review; admin links are refused by
// parseDocLink before this runs.
import { resolveAccess, isExpired, underReview } from "./permissions.ts";
import { parseDocLink, type BriefRead } from "./room.ts";

/** The link, tidied, if it opens a live document; otherwise why not. */
export async function checkDocLink(db: D1Database, link: unknown): Promise<{ url: string } | { error: string }> {
  const doc = parseDocLink(link);
  if ("error" in doc) return doc;
  const access = await resolveAccess(db, doc.key, doc.id);
  if (!access || isExpired(access.docExpiresAt)) return { error: "That document link doesn't open a document: it may be revoked, expired or mistyped" };
  if (underReview(access.docHiddenAt, access.permission)) return { error: "That document is under review: readers reported it" };
  return { url: doc.url };
}

// ----- the room's brief (spec §1, B5)

/** A brief is at most this many bytes (about 4 pages). */
export const BRIEF_MAX_BYTES = 20 * 1024;
const CAN_EDIT = new Set(["edit", "admin"]);

/**
 * Whether a link may be the room's brief: a comment or view link that opens a live document now. The
 * permission checked is the one the database holds, not the link's prefix (a link's permission can be
 * raised after it was made). Its id and its document's id, or why not.
 */
export async function briefLink(db: D1Database, link: unknown): Promise<{ url: string; doc_id: string; link_id: string } | { error: string }> {
  const doc = parseDocLink(link);
  if ("error" in doc) return doc;
  const access = await resolveAccess(db, doc.key, doc.id);
  if (!access || isExpired(access.docExpiresAt)) return { error: "That document link doesn't open a document: it may be revoked, expired or mistyped" };
  if (underReview(access.docHiddenAt, access.permission)) return { error: "That document is under review: readers reported it" };
  if (CAN_EDIT.has(access.permission)) return { error: "Every member would be able to rewrite the brief. Use a comment or view link." };
  return { url: doc.url, doc_id: access.documentId, link_id: access.linkId };
}

/**
 * The brief's state now, in one query and with no content: its hash, its size in bytes, and the sooner
 * of the document's and the link's expiry. Gone (and why) when the row is missing, either has expired,
 * the document is under review, the link was revoked, or the link can now edit it.
 */
export async function briefState(db: D1Database, docId: string, linkId: string, now = Date.now()): Promise<BriefRead> {
  const row = await db
    .prepare(
      `SELECT d.content_hash, length(CAST(d.content AS BLOB)) AS bytes, d.expires_at, d.hidden_at,
              l.is_active, l.permission, l.expires_at AS link_expires_at
       FROM documents d JOIN links l ON l.document_id = d.id WHERE d.id = ? AND l.id = ?`
    )
    .bind(docId, linkId)
    .first<{ content_hash: string; bytes: number; expires_at: string | null; hidden_at: string | null; is_active: number; permission: string; link_expires_at: string | null }>();
  const gone = (why: string): BriefRead => ({ state: "gone", why, hash: null, bytes: 0, expires_at: null });
  if (!row) return gone("it was deleted");
  if (row.hidden_at) return gone("it is under review");
  if (!row.is_active) return gone("its link was revoked");
  if (isExpired(row.expires_at, now) || isExpired(row.link_expires_at, now)) return gone("it expired");
  if (CAN_EDIT.has(row.permission)) return gone("its link can now edit it");
  const ends = [row.expires_at, row.link_expires_at].filter((t): t is string => !!t).sort((a, b) => Date.parse(a) - Date.parse(b));
  const read = { hash: row.content_hash, bytes: row.bytes, expires_at: ends[0] ?? null };
  return row.bytes > BRIEF_MAX_BYTES ? { state: "too_large", why: "it is over 20 KB", ...read } : { state: "ok", ...read };
}
