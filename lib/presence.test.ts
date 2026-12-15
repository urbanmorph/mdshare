// In-memory presence (lib/presence.ts): who is viewing a document, from heartbeats.
import { test } from "node:test";
import assert from "node:assert/strict";
import { heartbeat, getPresence, presenceSize, PRESENCE } from "./presence.ts";

const T = 1_000_000;

test("a viewer shows until their heartbeat is older than the expiry, even between cleanups", () => {
  heartbeat("doc-a", "s1", "Asha", T);
  assert.deepEqual(getPresence("doc-a", T + 1_000), [{ name: "Asha" }]);
  assert.deepEqual(getPresence("doc-a", T + PRESENCE.expiryMs + 1), [], "stale: not shown");
});

test("cleanup sweeps every document, not just the one asked about", () => {
  heartbeat("doc-b", "s1", "Ben", T);
  heartbeat("doc-c", "s1", "Cy", T);
  const before = presenceSize();
  getPresence("doc-x", T + PRESENCE.expiryMs + PRESENCE.cleanupMs + 1);
  assert.ok(presenceSize() < before, "stale entries of other documents are gone");
});

test("one document keeps at most a cap of sessions, dropping the oldest", () => {
  for (let i = 0; i < PRESENCE.maxSessions + 20; i++) heartbeat("doc-d", `s${i}`, `n${i}`, T + i);
  const names = getPresence("doc-d", T + PRESENCE.maxSessions + 20).map((v) => v.name);
  assert.equal(names.length, PRESENCE.maxSessions);
  assert.ok(!names.includes("n0") && names.includes(`n${PRESENCE.maxSessions + 19}`));
});

test("one name in several tabs shows once", () => {
  heartbeat("doc-e", "tab1", "Asha", T);
  heartbeat("doc-e", "tab2", "Asha", T);
  assert.deepEqual(getPresence("doc-e", T), [{ name: "Asha" }]);
});

test("who else is here: your own session left out, every other session counted (anonymous ones too)", async () => {
  const { othersPresent } = await import("./presence.ts");
  heartbeat("doc-o", "me", "Anonymous", T);
  assert.deepEqual(othersPresent("doc-o", "me", T), { names: [], count: 0 }, "only you");
  heartbeat("doc-o", "s2", "Anonymous", T);
  heartbeat("doc-o", "s3", "Anonymous", T);
  assert.deepEqual(othersPresent("doc-o", "me", T), { names: ["Anonymous"], count: 2 }, "two anonymous readers, one name");
  heartbeat("doc-o", "s4", "Ravi", T);
  assert.deepEqual(othersPresent("doc-o", "me", T), { names: ["Ravi", "Anonymous"], count: 3 }, "a real name first");
});
