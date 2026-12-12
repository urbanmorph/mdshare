import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, type Sql } from "./room.ts";
import { roomRequest } from "./room-api.ts";
import { hashToken } from "./tokens.ts";

function sqlite(): Sql {
  const d = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...b: unknown[]) {
      if (b.length === 0 && query.trim().split(";").filter((s) => s.trim()).length > 1) {
        d.exec(query);
        return { toArray: () => [] };
      }
      const rows = d.prepare(query).all(...(b as never[]));
      return { toArray: () => rows };
    },
  };
}

const T0 = Date.UTC(2026, 11, 12, 9);
let n = 0;

async function newRoom() {
  const room = new Room(sqlite());
  const id = `r${++n}`;
  const keys = ["mbr_host", "mbr_ravi"];
  const members = await Promise.all(keys.map(async (k, i) => ({ label: ["Sathya", "Ravi"][i], key_hash: await hashToken(k) })));
  const res = await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 3_600_000, members }) }), T0);
  assert.equal(res.status, 201);
  const call = (action: string, key: string | null, init: { body?: unknown; query?: string } = {}, now = T0) =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}${init.query ?? ""}`, {
        method: init.body === undefined ? "GET" : "POST",
        headers: key ? { "x-room-key": key } : {},
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
      now
    );
  return { room, call };
}

test("send and receive through the handler, keyed by the member's key", async () => {
  const { call } = await newRoom();
  const sent = await call("send", "mbr_host", { body: { text: "hello", to: ["Ravi"] } });
  assert.equal(sent.status, 201);
  const { seq, to } = (await sent.json()) as { seq: number; to: string[] };
  assert.deepEqual(to, ["Ravi"]);
  const got = (await (await call("receive", "mbr_ravi")).json()) as { messages: { seq: number; from: string; text: string }[]; cursor: number };
  assert.deepEqual(got.messages.map((m) => [m.seq, m.from, m.text]), [[seq, "Sathya", "hello"]]);
  const after = (await (await call("receive", "mbr_ravi", { query: `?since=${got.cursor}` })).json()) as { messages: unknown[] };
  assert.equal(after.messages.length, 0);
});

test("status lists the members", async () => {
  const { call } = await newRoom();
  const st = (await (await call("status", "mbr_ravi")).json()) as { members: { label: string; you?: true }[]; message_ttl_hours: number };
  assert.equal(st.message_ttl_hours, 1);
  assert.deepEqual(st.members.map((m) => [m.label, m.you ?? false]), [["Sathya", false], ["Ravi", true]]);
});

test("a missing or wrong key is a 404, like a document's", async () => {
  const { call } = await newRoom();
  assert.equal((await call("receive", null)).status, 404);
  assert.equal((await call("receive", "mbr_wrong")).status, 404);
});

test("an unknown room is a 404 and gets no tables", async () => {
  const room = new Room(sqlite());
  const res = await roomRequest(room, "nope", new Request("https://room/receive", { headers: { "x-room-key": "mbr_x" } }), T0);
  assert.equal(res.status, 404);
  assert.equal(room.exists(), false);
});

test("room errors keep their status; bad input is a 400", async () => {
  const { call } = await newRoom();
  assert.equal((await call("send", "mbr_host", { body: { text: "" } })).status, 400);
  assert.equal((await call("send", "mbr_host", { body: { text: "hi", to: "Ravi" } })).status, 400, "to must be a list");
  assert.equal((await call("receive", "mbr_host", { query: "?since=abc" })).status, 400);
  assert.equal((await call("nonsense", "mbr_host")).status, 404);
});

test("each member is rate limited on sends", async () => {
  const { call } = await newRoom();
  let last = 0;
  for (let i = 0; i < 31; i++) last = (await call("send", "mbr_host", { body: { text: `m${i}` } })).status;
  assert.equal(last, 429);
  assert.equal((await call("send", "mbr_ravi", { body: { text: "still fine" } })).status, 201, "per member, not per room");
});

test("expired messages are dropped before the next call, without waiting for the alarm", async () => {
  const { call } = await newRoom();
  await call("send", "mbr_host", { body: { text: "anyone?" } });
  const late = T0 + 3_600_000 + 1;
  const got = (await (await call("receive", "mbr_ravi", {}, late)).json()) as { messages: unknown[] };
  assert.equal(got.messages.length, 0);
  const told = (await (await call("receive", "mbr_host", {}, late)).json()) as { expired: { unread_by: string[] }[] };
  assert.deepEqual(told.expired.map((e) => e.unread_by), [["Ravi"]]);
});
