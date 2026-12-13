import { env } from "cloudflare:workers";

/** The Durable Object of an agent room (worker/agent-room.ts). */
export function roomStub(roomId: string): DurableObjectStub {
  const ns = (env as unknown as { AGENT_ROOM: DurableObjectNamespace }).AGENT_ROOM;
  return ns.get(ns.idFromName(roomId));
}

/** The room's Durable Object restarted under the request: ask the client to retry shortly. */
export function roomRestarting(): Response {
  return Response.json({ error: "The room is restarting. Try again in a moment." }, { status: 503, headers: { "Retry-After": "1" } });
}
