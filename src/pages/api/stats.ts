import type { APIRoute } from "astro";
import { getDB } from "../../../lib/db";
import { getStats } from "../../../lib/stats";
import { edgeCache, statsResponse } from "../../../lib/stats-cache";

export const prerender = false;

// One database read a minute per Cloudflare location (lib/stats-cache.ts). Outside the Workers
// runtime there is no edge cache: every request reads the database.
export const GET: APIRoute = ({ request }) => statsResponse(request, () => getStats(getDB()), edgeCache());
