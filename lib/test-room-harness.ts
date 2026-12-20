// One room for the agent-room tests: a Room over an in-memory SQLite, made through the room's API
// (roomRequest), as the Durable Object makes it. Each test file keeps its own helpers on top.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, type Member } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import type { RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";

/** A reply body: whatever JSON.parse gives for each field. */
export type Json = Record<string, ReturnType<typeof JSON.parse>>;

/** The room's answer when a call needs the person's approval. */
export const NEEDS_PERSON = "Ask your user first. Once they approve, call again with human: true.";

/** Asha (the owner, who made the room), Ravi and Meera: each member's label and key. */
export const MEMBERS = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };

/** One value from the room's kv table, or null. */
export const kv = (d: DatabaseSync, k: string) => (d.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: unknown } | undefined)?.v ?? null;

/** As the Durable Object's deleteAll: every table of the room's storage is gone. */
export const wipe = (d: DatabaseSync) => {
  for (const t of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) d.exec(`DROP TABLE ${t.name}`);
};

export type HarnessOptions<W extends string> = {
  /** The time the room is made at, and each call's time unless the test gives one. */
  t0: number;
  /** The start of the room's id; a number follows, so each room has its own per-member rate limits. */
  prefix: string;
  ttlMs: number;
  /** Left out, the Room's own default (every switch off). */
  features?: RoomFeatures;
  /** Each member's label and key, in the order they join; the first is the owner. Default: MEMBERS. */
  keys?: Record<W, string>;
  /** More fields for the create call (a name, a document). */
  create?: Json;
  /** Effects on top of the recorded ones (`pushed`, `removed`). */
  effects?: (made: { d: DatabaseSync; room: () => Room; reopen: (features?: RoomFeatures) => void }) => Partial<Effects>;
  /** A reply that is not JSON fails the call. Default: its data is {}. */
  strictJson?: boolean;
};

const made = new Map<string, number>();

export async function roomHarness<W extends string = keyof typeof MEMBERS>(o: HarnessOptions<W>) {
  const { t0 } = o;
  const keys = { ...(o.keys ?? (MEMBERS as Record<W, string>)) };
  const d = new DatabaseSync(":memory:");
  let room = new Room(sqlite(d), o.features);
  /** The same storage, opened with these switches: what a deploy does, or a close that empties the room. */
  const reopen = (features?: RoomFeatures) => void (room = new Room(sqlite(d), features));
  const n = (made.get(o.prefix) ?? 0) + 1;
  made.set(o.prefix, n);
  const id = `${o.prefix}${n}`;
  const members = await Promise.all(Object.entries<string>(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const pushed: number[] = [];
  const removed: number[] = [];
  const effects: Effects = {
    delivered: (seq) => void pushed.push(seq),
    removed: (idx) => void removed.push(idx),
    closed: async () => {},
    ...o.effects?.({ d, room: () => room, reopen }),
  };
  /** A call as the Durable Object gets it: with a body it is a POST. */
  const raw = (action: string, key: string | null, body?: unknown, now = t0, more: { query?: string; client?: string } = {}) =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}${more.query ?? ""}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { ...(key ? { "x-room-key": key } : {}), ...(more.client ? { "x-room-client": more.client } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      now,
      effects
    );
  const created = await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: o.ttlMs, members, ...o.create }) }), t0, effects);
  assert.equal(created.status, 201);
  /** A member's call, with its status and its reply. */
  const call = async (action: string, who: W, body?: unknown, now = t0, more: { query?: string; client?: string } = {}) => {
    const res = await raw(action, keys[who], body, now, more);
    return { status: res.status, data: (await (o.strictJson ? res.json() : res.json().catch(() => ({})))) as Json };
  };
  const member = async (who: W) => room.member(await hashToken(keys[who])) as Member;
  return { d, id, t0, keys, effects, pushed, removed, room: () => room, reopen, raw, call, member };
}

type Drainable<W extends string> = Pick<Awaited<ReturnType<typeof roomHarness<W>>>, "call" | "raw" | "keys" | "t0">;

/** A member's waiting room events, confirmed, so the next read shows only new ones. */
export async function drain<W extends string>(r: Drainable<W>, who: W, now = r.t0): Promise<[string, string][]> {
  const got = (await r.call("receive", who, undefined, now)).data;
  assert.equal((await r.raw(`receive?since=${got.cursor}`, r.keys[who], undefined, now)).status, 200);
  return (got.messages as Json[]).filter((m) => m.event).map((m) => [m.event, m.text]);
}

/** Every member's waiting events, confirmed, in the order they joined. */
export async function drainAll<W extends string>(r: Drainable<W>, now = r.t0) {
  for (const who of Object.keys(r.keys) as W[]) await drain(r, who, now);
}
