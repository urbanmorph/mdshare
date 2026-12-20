// Custom worker entry point for Astro 5 + Cloudflare Workers
// Handles: Astro pages/API, WebSocket upgrades, Durable Objects, Cron

import type { SSRManifest } from "astro";
import { App } from "astro/app";
import { handle } from "@astrojs/cloudflare/handler";
import { resolveAccess, isExpired, underReview } from "../lib/permissions";
import { SECURITY_HEADERS } from "../lib/security-headers";
import { MCP_VERSION } from "../lib/version";
import { runCleanup } from "../lib/cleanup";

type IncomingRequest = Parameters<ExportedHandlerFetchHandler>[0];
// Astro's handler names the same runtime Request through the package's module types, which TypeScript
// treats as a different type from the global one: say so once, here (types only, nothing at run time).
type AstroRequest = Parameters<typeof handle>[2];
const forAstro = (r: IncomingRequest) => r as unknown as AstroRequest;

// Re-export the Durable Object class
import { DocumentWebSocket } from "../worker/document-ws";
import { AgentRoom } from "../worker/agent-room";
import { isSessionGone, logUrl } from "../lib/ws-errors";
import { LINK_HEADER, LINK_EXPIRES_HEADER, DOC_EXPIRES_HEADER } from "../lib/broadcast";
import { handleMcp, mcpClient } from "../lib/hosted-mcp";
import { checkRateLimit } from "../lib/rate-limit";
import { clientIp } from "../lib/request";
import { ROOM_ID } from "../lib/room";
import { roomRestarting } from "../lib/room-stub";
import { roomFeatures } from "../lib/room-features";
import { serveVideo, VIDEO_PATH } from "../lib/video-route";
export { DocumentWebSocket, AgentRoom };

interface Env {
  DB: D1Database;
  DOCUMENT_WS: DurableObjectNamespace;
  AGENT_ROOM: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** The room feature switches that are on, a comma list (lib/room-features.ts). */
  ROOM_FEATURES?: string;
  [key: string]: unknown;
}

export function createExports(manifest: SSRManifest) {
  const app = new App(manifest);
  return {
    default: {
      async fetch(
        request: IncomingRequest,
        env: Env,
        ctx: ExecutionContext
      ): Promise<Response> {
        const url = new URL(request.url);

        // The hosted MCP server (lib/hosted-mcp.ts): document reads and agent rooms. Its calls go to the API in-process,
        // so a share key never appears in a request URL that Cloudflare logs.
        if (url.pathname === "/mcp") {
          const ip = clientIp(request);
          return handleMcp(request, {
            // generous: claude.ai and ChatGPT connectors call from shared IPs, so one IP is many people
            allow: () => checkRateLimit(ip, "mcp", { max: 300, windowSec: 60 }).allowed,
            // the room features switched on here (the live site's are in wrangler.jsonc vars)
            features: roomFeatures(env.ROOM_FEATURES),
            callApi: (path, init) =>
              handle(manifest, app, forAstro(new Request(new URL(path, url.origin), {
                method: init?.method ?? "GET",
                body: init?.body,
                headers: {
                  accept: "application/json",
                  "content-type": "application/json",
                  "cf-connecting-ip": ip,
                  "user-agent": `mdshare-hosted-mcp/${MCP_VERSION}`,
                  // which app the agent runs in, for the rooms' usage counts (a few fixed names)
                  "x-room-client": mcpClient(request.headers),
                },
              }) as IncomingRequest), env, ctx),
          });
        }

        // An agent room's live connection (worker/agent-room.ts). The member key comes in the
        // first message, so the URL carries none.
        const live = /^\/api\/rooms\/([^/]+)\/live$/.exec(url.pathname);
        if (live && request.headers.get("Upgrade") === "websocket") {
          const ip = clientIp(request);
          if (!checkRateLimit(ip, "room-live", { max: 60, windowSec: 60 }).allowed) {
            return Response.json({ error: "Too many requests" }, { status: 429 });
          }
          if (!ROOM_ID.test(live[1])) return Response.json({ error: "Not found" }, { status: 404 });
          try {
            return await env.AGENT_ROOM.get(env.AGENT_ROOM.idFromName(live[1])).fetch(request);
          } catch (err) {
            // the room restarted under the upgrade (a deploy, maintenance): the client reconnects
            if (isSessionGone(err)) return roomRestarting();
            throw err;
          }
        }

        // Intercept WebSocket upgrades before they reach Astro
        if (
          url.pathname.startsWith("/api/ws/") &&
          request.headers.get("Upgrade") === "websocket"
        ) {
          try {
            const id = url.pathname.split("/")[3];
            const key = url.searchParams.get("key");
            if (!id || !key) {
              return Response.json({ error: "Not found" }, { status: 404 });
            }

            const resolved = await resolveAccess(env.DB, key, id);
            if (!resolved || isExpired(resolved.docExpiresAt)) {
              return Response.json({ error: "Not found" }, { status: 404 });
            }
            if (underReview(resolved.docHiddenAt, resolved.permission)) {
              return Response.json({ error: "Under review" }, { status: 403 });
            }

            const doBinding = env.DOCUMENT_WS;
            if (!doBinding) {
              return Response.json(
                { error: "WebSocket not available" },
                { status: 503 }
              );
            }

            const doId = doBinding.idFromName(id);
            const stub = doBinding.get(doId);
            // the link this socket opened with, so revoking it can close the socket; set here,
            // overwriting anything a client sent under the same name
            const headers = new Headers(request.headers);
            headers.set(LINK_HEADER, resolved.linkId);
            // when the link and the document expire: whichever comes first ends the socket's access
            for (const [name, at] of [[LINK_EXPIRES_HEADER, resolved.linkExpiresAt], [DOC_EXPIRES_HEADER, resolved.docExpiresAt]] as const) {
              if (at) headers.set(name, at);
              else headers.delete(name);
            }
            return await stub.fetch(request.url, { headers });
          } catch (err) {
            // the document's live session restarted under the upgrade (a deploy, or
            // Cloudflare's maintenance): the browser reconnects, so ask it to
            if (isSessionGone(err)) {
              console.warn("WS upgrade: live session restarting, client will retry", {
                url: logUrl(request.url),
                colo: (request as IncomingRequest).cf?.colo,
                error: err instanceof Error ? err.message : String(err),
              });
              return new Response("Live sync is restarting. Reconnect.", {
                status: 503,
                headers: { "Retry-After": "1" },
              });
            }
            console.error("WS upgrade failed", {
              url: logUrl(request.url),
              colo: (request as IncomingRequest).cf?.colo,
              error:
                err instanceof Error
                  ? { name: err.name, message: err.message, stack: err.stack }
                  : String(err),
            });
            throw err;
          }
        }

        // Everything else goes through Astro. /video/* is the one static path that reaches the Worker
        // (wrangler.jsonc assets.run_worker_first): it answers Range there (lib/video-route.ts), and a
        // missing file falls through to Astro's 404 page.
        let response: Response;
        try {
          const video = url.pathname.startsWith(VIDEO_PATH) ? await serveVideo(request, env.ASSETS) : null;
          response = video ?? (await handle(manifest, app, forAstro(request), env, ctx));
        } catch (err) {
          console.error("Astro handler failed", {
            url: logUrl(request.url),
            method: request.method,
            error:
              err instanceof Error
                ? { name: err.name, message: err.message, stack: err.stack }
                : String(err),
          });
          throw err;
        }

        // Add security headers
        const headers = new Headers(response.headers);
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);

        if (url.pathname.startsWith("/d/") || url.pathname.startsWith("/r/")) {
          headers.set("X-Robots-Tag", "noindex, nofollow");
        }

        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      },

      async scheduled(
        _controller: ScheduledController,
        env: Env,
        _ctx: ExecutionContext
      ) {
        // Daily cron: expired documents, stale rate-limit windows, unused keyrings (lib/cleanup.ts)
        await runCleanup(env.DB, Date.now());
      },
    } satisfies ExportedHandler<Env>,
    DocumentWebSocket,
    AgentRoom,
  };
}
