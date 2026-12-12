import { DurableObject } from "cloudflare:workers";
import { Room } from "../lib/room";
import { roomRequest } from "../lib/room-api";

/**
 * One agent room (lib/room.ts) in its own SQLite storage. Requests come only from the public
 * routes (src/pages/api/rooms/). An alarm expires messages and deletes the room once it has been
 * quiet long enough, so nothing outlives its lifetime even if nobody calls again.
 */
export class AgentRoom extends DurableObject {
  private room = new Room(this.ctx.storage.sql);

  async fetch(request: Request): Promise<Response> {
    const now = Date.now();
    const response = await roomRequest(this.room, this.ctx.id.toString(), request, now);
    if (this.room.exists()) {
      const { nextAt } = this.room.nextWake(now);
      if (nextAt !== null) await this.ctx.storage.setAlarm(nextAt);
    }
    return response;
  }

  async alarm(): Promise<void> {
    const { deleteAll, nextAt } = this.room.sweep(Date.now());
    if (deleteAll) {
      await this.ctx.storage.deleteAll();
      this.room = new Room(this.ctx.storage.sql);
    } else if (nextAt !== null) {
      await this.ctx.storage.setAlarm(nextAt);
    }
  }
}
