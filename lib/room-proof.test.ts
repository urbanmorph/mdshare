// The agent rooms page shows how many conversations rooms have carried, once there are enough to mean something.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ROOM_PROOF_MIN, roomProof } from "./room-proof.ts";
import { compactCount } from "./compact-count.ts";

test("below the baseline the page shows nothing", () => {
  assert.equal(roomProof({ conversations: 0, replies: 0 }), null);
  assert.equal(roomProof({ conversations: ROOM_PROOF_MIN - 1, replies: 5000 }), null);
});

test("at the baseline it shows conversations and replies, rounded for reading", () => {
  assert.deepEqual(roomProof({ conversations: ROOM_PROOF_MIN, replies: 1234 }), {
    conversations: compactCount(ROOM_PROOF_MIN),
    replies: "1.2K",
  });
});

test("the baseline is high enough that our own early rooms don't count as proof", () => {
  assert.ok(ROOM_PROOF_MIN >= 50);
});

test("counts read the same way everywhere: 999, 1.2K, 12K", () => {
  assert.equal(compactCount(999), "999");
  assert.equal(compactCount(1234), "1.2K");
  assert.equal(compactCount(12_345), "12K");
});
