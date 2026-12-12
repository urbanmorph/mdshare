import { env } from "cloudflare:workers";

/** The Durable Object of an agent room (worker/agent-room.ts). */
export function roomStub(roomId: string): DurableObjectStub {
  const ns = (env as { AGENT_ROOM: DurableObjectNamespace }).AGENT_ROOM;
  return ns.get(ns.idFromName(roomId));
}
