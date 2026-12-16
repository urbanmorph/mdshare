import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { getDB, rateLimitSalt } from "../../../../../lib/db";
import { reportRequest } from "../../../../../lib/report";

export const prerender = false;

// A reader reports a document (lib/report.ts).
export const POST: APIRoute = ({ request, params }) =>
  reportRequest(getDB(), request, params.id!, {
    secret: (env as { TURNSTILE_SECRET?: string }).TURNSTILE_SECRET,
    salt: rateLimitSalt(),
  });
