import { DurableObject } from "cloudflare:workers";
import { logUrl, sendAll } from "../lib/ws-errors";
import { LINK_HEADER, LINK_EXPIRES_HEADER, DOC_EXPIRES_HEADER } from "../lib/broadcast";

const linkTag = (linkId: string) => `link:${linkId}`;
/** How long a revoke or a delete is remembered, against an upgrade that raced it. */
const REMEMBER_MS = 60_000;
/** The Workers limit on a WebSocket tag's length. */
const MAX_TAG = 256;

type Attachment = { linkExp?: number; docExp?: number };
const ms = (iso: string | null | undefined) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : undefined;
};

/** Closes a socket whose link or document has expired; true if it did. */
function closeIfExpired(ws: WebSocket, now: number): boolean {
  const a = (ws.deserializeAttachment() as Attachment | null) ?? {};
  const ends = Math.min(a.linkExp ?? Infinity, a.docExp ?? Infinity);
  if (ends > now) return false;
  try {
    ws.close(4001, "Access expired");
  } catch {
    // already closing
  }
  return true;
}

/**
 * Durable Object that fans a document's saved content out to its open WebSocket connections.
 * Uses the Hibernation API to sleep when no clients are connected (free tier friendly).
 *
 * Content only ever comes from the server: PUT/PATCH save and sanitize it, then post it to
 * /broadcast (lib/broadcast.ts). Clients send nothing but pings; anything else is ignored.
 */
export class DocumentWebSocket extends DurableObject {
  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);

      // Non-WebSocket: broadcast an update to all connected clients (called by API routes)
      if (request.headers.get("Upgrade") !== "websocket") {
        // a link was revoked (or the document deleted): close the sockets that opened with it
        if (request.method === "POST" && url.pathname.endsWith("/close")) {
          const { link } = (await request.json().catch(() => ({}))) as { link?: string };
          // remembered for a minute: an upgrade already past the Worker's access check when this
          // ran must not slip in afterwards (see the upgrade below)
          await this.ctx.storage.put(link ? `revoked:${link}` : "deleted", Date.now() + REMEMBER_MS);
          const sockets = link ? this.ctx.getWebSockets(linkTag(link)) : this.ctx.getWebSockets();
          for (const ws of sockets) {
            try {
              ws.close(4001, link ? "Link revoked" : "Document deleted");
            } catch {
              // already closing
            }
          }
          return new Response(String(sockets.length));
        }
        // a re-activated link works again at once, whatever a recent revoke remembered
        if (request.method === "POST" && url.pathname.endsWith("/reopen")) {
          const { link } = (await request.json().catch(() => ({}))) as { link?: string };
          if (link) await this.ctx.storage.delete(`revoked:${link}`);
          return new Response("ok");
        }
        // the document's expiry changed: every socket ends at the new time (closed now if it has passed)
        if (request.method === "POST" && url.pathname.endsWith("/expiry")) {
          const { expires_at } = (await request.json().catch(() => ({}))) as { expires_at?: string | null };
          const docExp = ms(expires_at);
          const now = Date.now();
          for (const ws of this.ctx.getWebSockets()) {
            const a = (ws.deserializeAttachment() as Attachment | null) ?? {};
            ws.serializeAttachment({ ...a, docExp });
            closeIfExpired(ws, now);
          }
          return new Response("ok");
        }
        if (request.method === "POST" && url.pathname.endsWith("/broadcast")) {
          // a socket whose link has expired since it connected gets nothing more: close it instead
          const now = Date.now();
          const live = this.ctx.getWebSockets().filter((ws) => !closeIfExpired(ws, now));
          sendAll(live, await request.text());
          return new Response("ok");
        }
        return new Response("Expected WebSocket", { status: 426 });
      }

      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];

      // Accept with hibernation
      const link = request.headers.get(LINK_HEADER);
      const now = Date.now();
      const until = async (key: string) => ((await this.ctx.storage.get<number>(key)) ?? 0) > now;
      if ((await until("deleted")) || (link && (await until(`revoked:${link}`)))) {
        // revoked or deleted after the Worker checked access, before this socket got here
        server.accept();
        server.close(4001, "Access ended");
        return new Response(null, { status: 101, webSocket: client });
      }
      if (!link || link.length > MAX_TAG) console.warn("DocumentWebSocket: socket without a link tag; revoking can't close it", { hasLink: !!link });
      this.ctx.acceptWebSocket(server, link && link.length <= MAX_TAG ? [linkTag(link)] : []);
      server.serializeAttachment({ linkExp: ms(request.headers.get(LINK_EXPIRES_HEADER)), docExp: ms(request.headers.get(DOC_EXPIRES_HEADER)) } satisfies Attachment);

      return new Response(null, { status: 101, webSocket: client });
    } catch (err) {
      console.error("DocumentWebSocket.fetch failed", {
        url: logUrl(request.url),
        method: request.method,
        upgrade: request.headers.get("Upgrade"),
        error:
          err instanceof Error
            ? { name: err.name, message: err.message, stack: err.stack }
            : String(err),
      });
      throw err;
    }
  }

  /**
   * The client closed, or answered our close (a revoked link, a deleted document). Answer it, so
   * the close completes on both sides and the socket leaves getWebSockets().
   */
  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "Closed");
    } catch {
      // already closed
    }
  }

  /**
   * Called when a WebSocket receives a message: a keep-alive ping gets a pong.
   */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    try {
      if (JSON.parse(message)?.type !== "ping") return;
      // a link that expired since the last save ends here too, not only at the next broadcast
      if (closeIfExpired(ws, Date.now())) return;
      ws.send(JSON.stringify({ type: "pong" }));
    } catch {
      // Ignore invalid JSON
    }
  }
}
