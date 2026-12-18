// A recording's transcript parts in the database (spec B6): what lib/room-recorder.ts needs, on D1.
//
// A part is an ordinary document that the room made and only the room writes: it has one view
// link and no edit or admin link, so nobody can change the record. It is saved through mdshare's
// own save path (commitContent: the sanitizer, the conditional write, the live update to open
// pages), with no version copy.
//
// The room writes only to documents it made: every id here comes from the room's own `parts`
// table, never from a caller.
import { commitContent } from "./commit.ts";
import { sanitizeMarkdown, contentHash, titleFrom } from "./sanitize.ts";
import { hashToken, tokenPrefix } from "./tokens.ts";
import type { RecorderDeps } from "./room-recorder.ts";
import type { PartDoc, Stored } from "./room.ts";

/** What only a Worker can do: tell a document's open pages (lib/broadcast.ts). */
export type Live = {
  broadcast?: (id: string, content: string, hash: string) => Promise<void>;
  closeLive?: (id: string) => Promise<void>;
};

const size = (s: string) => new TextEncoder().encode(s).length;

export function recorderDeps(db: D1Database, live: Live = {}): RecorderDeps {
  return {
    async readPart(docId) {
      return (await db.prepare("SELECT content, content_hash, expires_at, hidden_at FROM documents WHERE id = ?").bind(docId).first<PartDoc>()) ?? null;
    },

    async commit(docId, current, raw) {
      const res = await commitContent(db, docId, { current, raw, baseHash: null, editedVia: "room", editedBy: "mdshare room", t0: Date.now(), broadcast: live.broadcast, keepVersion: false });
      if (res.status === 409) return { status: "conflict" };
      if (res.status === 404) return { status: "gone" };
      if (!res.ok) return { status: "rejected" };
      const { content_hash } = (await res.json()) as { content_hash: string };
      // the size before the sanitizer: never less than what was stored, and the next read corrects it
      return { status: "updated", content_hash, bytes: size(raw) };
    },

    async createPart(plan) {
      const content = await sanitizeMarkdown(plan.header);
      const hash = await contentHash(content);
      await db.batch([
        // OR IGNORE: a retry with the same plan (its answer was lost) must not fail, or make a second one
        db
          .prepare("INSERT OR IGNORE INTO documents (id, title, content, content_hash, expires_at, source) VALUES (?, ?, ?, ?, ?, 'room')")
          .bind(plan.doc_id, titleFrom(content) ?? "Room transcript", content, hash, plan.expires_at),
        // a view link, and no other: its token is not kept in a readable form, since nobody lists this document's links
        db
          .prepare("INSERT OR IGNORE INTO links (id, document_id, token_prefix, token_hash, permission, label) VALUES (?, ?, ?, ?, 'view', 'room')")
          .bind(plan.link_id, plan.doc_id, tokenPrefix(plan.token), await hashToken(plan.token)),
      ]);
      // what the database holds: the same whether this call made it or an earlier one did
      const stored = await db
        .prepare("SELECT content_hash, length(CAST(content AS BLOB)) AS bytes, source FROM documents WHERE id = ?")
        .bind(plan.doc_id)
        .first<Stored & { source: string }>();
      if (!stored) throw new Error("the part's document was not created");
      // OR IGNORE also skips a row when some other document already has this id (about 1 in 10^12):
      // the room must never write to a document it didn't make
      if (stored.source !== "room" || stored.content_hash !== hash) throw new Error("another document has the part's id");
      return { content_hash: stored.content_hash, bytes: stored.bytes };
    },

    async deleteParts(docIds) {
      if (!docIds.length) return;
      // its links and reports go with each document (ON DELETE CASCADE)
      await db.batch(docIds.map((id) => db.prepare("DELETE FROM documents WHERE id = ?").bind(id)));
      for (const id of docIds) await live.closeLive?.(id);
    },
  };
}
