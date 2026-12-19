import type { APIRoute } from "astro";
import { nanoid } from "nanoid";
import { getDB, rateLimitSalt } from "../../../../lib/db";
import { readJson, rateLimit, clientIp } from "../../../../lib/request";
import { checkDurableRateLimit, rateLimitResponse } from "../../../../lib/rate-limit";
import { generateMemberKey, hashToken } from "../../../../lib/tokens";
import { parseCreate, roomUrl, roomInvite } from "../../../../lib/room";
import { roomStub, roomRestarting } from "../../../../lib/room-stub";
import { isSessionGone } from "../../../../lib/ws-errors";
import { incrementStat } from "../../../../lib/stats";
import { checkDocLink } from "../../../../lib/room-doc";
import { roomFeatures } from "../../../../lib/room-features";
import { env } from "cloudflare:workers";

export const prerender = false;

// Per-IP limits are generous: rooms made through the hosted MCP server arrive from the AI
// provider's shared IPs (claude.ai, ChatGPT), so one IP is many people. A room costs nothing until
// it's used, and deletes itself; each member is limited inside the room (lib/room-api.ts).
const PER_MINUTE = { max: 30, windowSec: 60 };
const PER_DAY = { max: 500, windowSec: 86400 };

/** Create an agent room: one link per member, the first one the caller's. */
export const POST: APIRoute = async ({ request }) => {
  const limited = rateLimit(request, "room-create", PER_MINUTE);
  if (limited) return limited;
  const db = getDB();
  const ip = clientIp(request);
  const daily = await checkDurableRateLimit(db, ip, "room-create-daily", PER_DAY, rateLimitSalt());
  if (!daily.allowed) return rateLimitResponse(daily);

  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = parseCreate(body, roomFeatures((env as { ROOM_FEATURES?: string }).ROOM_FEATURES));
  if ("error" in parsed) return Response.json({ error: parsed.error }, { status: 400 });
  if (parsed.docUrl) {
    const doc = await checkDocLink(db, parsed.docUrl);
    if ("error" in doc) return Response.json({ error: doc.error }, { status: 400 });
  }

  const roomId = nanoid(10);
  const keys = parsed.labels.map(() => generateMemberKey());
  const members = await Promise.all(parsed.labels.map(async (label, i) => ({ label, key_hash: await hashToken(keys[i]) })));
  let created: Response;
  try {
    created = await roomStub(roomId).fetch("https://room/create", {
      method: "POST",
      body: JSON.stringify({ room_id: roomId, ttl_ms: parsed.ttlMs, doc_url: parsed.docUrl, name: parsed.name ?? null, members }),
    });
  } catch (err) {
    if (isSessionGone(err)) return roomRestarting();
    throw err;
  }
  if (created.status !== 201) return Response.json({ error: "Could not create the room" }, { status: 502 });
  // the room exists now: a failed count must not answer 500 (the client would retry and make another)
  await incrementStat(db, "rooms_created").catch((err) => console.error("rooms_created count failed", String(err)));

  const host = parsed.labels[0];
  return Response.json(
    {
      room_id: roomId,
      // the room's name, when it was given one (the `names` switch)
      ...(parsed.name ? { name: parsed.name } : {}),
      message_ttl_hours: parsed.ttlMs / 3_600_000,
      doc_url: parsed.docUrl,
      members: parsed.labels.map((label, i) => {
        const url = roomUrl(roomId, keys[i]);
        return i === 0 ? { label, url, you: true } : { label, url, invite: roomInvite(label, host, url, parsed.docUrl, parsed.ttlMs / 3_600_000, false, parsed.name ?? null) };
      }),
      note: "The first link is yours: keep it. Send every other member their own link or invite. A link lets anyone read and send as that member, so share each one only with its member.",
    },
    { status: 201 }
  );
};
