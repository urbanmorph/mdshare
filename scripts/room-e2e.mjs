// An agent room, end to end, against a LOCAL site (the real Worker, Durable Object, local D1 and R2:
// wrangler dev) or against the staging Worker (ROOM_E2E_BASE=https://mdshare-staging.<account>.workers.dev). The unit tests run the room's logic on SQLite in Node; this checks the parts they
// can't reach: the public route, the Durable Object's glue and its alarm.
//
//   npm run dev                      # in one terminal: builds, then serves http://localhost:3737
//   npm run db:migrate:local         # once, and after adding a migration
//   node scripts/room-e2e.mjs        # in another
//
// It never runs against the live site: a real room writes a summary row there, and the rule is no
// test data in production tables. Add a step here with each piece of rooms work.
import assert from "node:assert/strict";

const BASE = process.env.ROOM_E2E_BASE ?? "http://localhost:3737";
const host = new URL(BASE).hostname;
const staging = /^mdshare-staging\.[a-z0-9-]+\.workers\.dev$/.test(host);
if (host !== "localhost" && host !== "127.0.0.1" && !staging) {
  console.error(`Refusing to run against ${host}: this test makes real rooms. Use a local site (npm run dev) or the staging Worker.`);
  process.exit(2);
}

let steps = 0;
async function step(name, run) {
  await run();
  steps++;
  console.log(`ok ${steps} - ${name}`);
}
const call = async (path, init = {}) => {
  const res = await fetch(`${BASE}${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-room-client": init.client ?? "" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // not JSON: the caller checks the status
  }
  return { status: res.status, data };
};
const keyOf = (url) => new URL(url).searchParams.get("key");

try {
  await fetch(BASE, { signal: AbortSignal.timeout(5000) });
} catch {
  console.error(`No site at ${BASE}. Start it with: npm run dev`);
  process.exit(2);
}

let id, asha, ravi;

await step("create a room: one link per member", async () => {
  const r = await call("/api/rooms", { body: { members: ["Asha", "Ravi"], message_ttl_hours: 1 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  id = r.data.room_id;
  [asha, ravi] = r.data.members.map((m) => keyOf(m.url));
});
const room = (action, key, init) => call(`/api/rooms/${id}/${action}?key=${key}${init?.query ?? ""}`, init);

await step("send, receive, confirm: the message is gone once confirmed", async () => {
  const sent = await room("send", asha, { body: { text: "hello from the local test", human: true } });
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  const got = await room("receive", ravi);
  assert.deepEqual(got.data.messages.map((m) => [m.from, m.text]), [["Asha", "hello from the local test"]]);
  const after = await room("receive", ravi, { query: `&since=${got.data.cursor}` });
  assert.equal(after.data.messages.length, 0);
});

await step("status: members, and who created the room", async () => {
  const st = await room("status", ravi);
  assert.deepEqual(st.data.members.map((m) => [m.label, m.creator ?? false]), [["Asha", true], ["Ravi", false]]);
});

await step("only the creator can manage; a new member's link works; a removed one's stops", async () => {
  assert.equal((await room("manage", ravi, { body: { action: "add_member", label: "Meera" } })).status, 403);
  const added = await room("manage", asha, { body: { action: "add_member", label: "Meera" } });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  const meera = keyOf(added.data.url);
  assert.equal((await room("status", meera)).status, 200);
  assert.equal((await room("manage", asha, { body: { action: "remove_member", label: "Meera" } })).status, 200);
  assert.equal((await room("status", meera)).status, 404);
});

await step("a wrong key and an unknown room are both 404", async () => {
  assert.equal((await room("status", "mbr_" + "x".repeat(32))).status, 404);
  assert.equal((await call(`/api/rooms/nosuchroom1/status?key=${asha}`)).status, 404);
});

await step("close the room: every link stops working", async () => {
  assert.equal((await room("manage", asha, { body: { action: "close_room" } })).status, 200);
  assert.equal((await room("status", asha)).status, 404);
  assert.equal((await room("status", ravi)).status, 404);
});

console.log(`\n${steps} steps passed against ${BASE}`);
