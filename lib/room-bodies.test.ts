// The public route forwards a message's body through sendBody (lib/room-bodies.ts) on every message, with
// every switch off, on the live site. These run each kind of body two ways, as it came (as the route did
// before) and through sendBody, against a real room, and expect the very same answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Room } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { NO_FEATURES, roomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";
import { sendBody } from "./room-bodies.ts";

const T0 = Date.UTC(2026, 11, 18, 9);
let rooms = 0;

/** A fresh room each time, so both ways start from the same state; the answer to one send. */
async function send(body: string, features = NO_FEATURES): Promise<{ status: number; data: Record<string, unknown> }> {
  const room = new Room(sqlite(), features);
  const id = `body${++rooms}`;
  const effects: Effects = { delivered() {}, removed() {}, closed: async () => {} };
  const members = await Promise.all(["Asha", "Ravi"].map(async (label) => ({ label, key_hash: await hashToken(`mbr_${label}`) })));
  await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 3_600_000, members }) }), T0, effects);
  const res = await roomRequest(room, id, new Request("https://room/send", { method: "POST", headers: { "x-room-key": "mbr_Asha" }, body }), T0, effects);
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

const BODIES: [string, string][] = [
  ["not JSON", "hello {"],
  ["empty", ""],
  ["a JSON array", "[1, 2]"],
  ["a JSON string", '"hello"'],
  ["JSON null", "null"],
  ["a message with two unknown extra fields", JSON.stringify({ text: "hi", human: true, colour: "red", key: "mbr_sneaky" })],
  ["a message with every field", JSON.stringify({ text: "hi", to: ["Ravi"], human: false })],
  ["a message with a bad to", JSON.stringify({ text: "hi", to: "Ravi" })],
  ["a message with no text", JSON.stringify({ human: true })],
];

for (const [what, body] of BODIES) {
  test(`switches off: ${what} gets the same answer through sendBody as before`, async () => {
    const before = await send(body);
    const now = await send(sendBody(body, false));
    assert.equal(now.status, before.status);
    assert.equal(now.data.error, before.data.error);
    assert.deepEqual(now.data.to, before.data.to);
    assert.equal(now.data.summary, before.data.summary);
  });
}

test("result_for reaches the room only where tasks are switched on", () => {
  const body = JSON.stringify({ text: "done", result_for: 3, human: true });
  assert.equal(JSON.parse(sendBody(body, false)).result_for, undefined);
  assert.equal(JSON.parse(sendBody(body, true)).result_for, 3);
  assert.equal(JSON.parse(sendBody(JSON.stringify({ text: "x", key: "mbr_sneaky" }), roomFeatures("tasks").has("tasks"))).key, undefined, "nothing unnamed goes on");
});
