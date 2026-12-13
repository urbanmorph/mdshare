import { env } from "cloudflare:workers";

/** Set by the Worker on a live-sync upgrade: the link the socket opened with (never from the client). */
export const LINK_HEADER = "x-mdshare-link";
/** Set by the Worker with it: when that link expires (ISO), if it does. */
export const LINK_EXPIRES_HEADER = "x-mdshare-link-expires";
/** Set by the Worker with it: when the document expires (ISO), if it does; updated by docExpiryChanged. */
export const DOC_EXPIRES_HEADER = "x-mdshare-doc-expires";

/**
 * Broadcast a document update to all connected WebSocket clients
 * via the Durable Object. Called after API writes (PUT, PATCH).
 */
export async function broadcastUpdate(
  documentId: string,
  content: string,
  contentHash: string
): Promise<void> {
  try {
    const doBinding = (env as { DOCUMENT_WS?: DurableObjectNamespace }).DOCUMENT_WS;
    if (!doBinding) return;

    const doId = doBinding.idFromName(documentId);
    const stub = doBinding.get(doId);

    await stub.fetch("https://internal/broadcast", {
      method: "POST",
      body: JSON.stringify({
        type: "update",
        content,
        content_hash: contentHash,
      }),
    });
  } catch {
    // Non-critical — if broadcast fails, polling will catch up
  }
}

/**
 * Closes a document's live connections: those opened with one link (it was revoked), or all of
 * them (the document was deleted). Best effort: the revoke or delete has already happened, so a
 * failure here is logged, never returned; the connection would otherwise end at its next reconnect.
 */
export async function closeLiveConnections(documentId: string, linkId?: string): Promise<void> {
  await liveSessions(documentId, "/close", linkId ? { link: linkId } : {});
}

/** Tells the document's live connections a link works again (re-activated), so a recent revoke doesn't keep it out. */
export async function linkReopened(documentId: string, linkId: string): Promise<void> {
  await liveSessions(documentId, "/reopen", { link: linkId });
}

/** Tells the document's live connections its expiry changed (or was cleared), so they end at the new time. */
export async function docExpiryChanged(documentId: string, expiresAt: string | null): Promise<void> {
  await liveSessions(documentId, "/expiry", { expires_at: expiresAt });
}

async function liveSessions(documentId: string, path: string, body: unknown): Promise<void> {
  try {
    const doBinding = (env as { DOCUMENT_WS?: DurableObjectNamespace }).DOCUMENT_WS;
    if (!doBinding) return;
    await doBinding.get(doBinding.idFromName(documentId)).fetch(`https://internal${path}`, { method: "POST", body: JSON.stringify(body) });
  } catch (err) {
    console.warn(`live sessions ${path} failed`, { documentId, error: err instanceof Error ? err.message : String(err) });
  }
}
