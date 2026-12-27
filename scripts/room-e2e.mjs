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
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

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

await step("a file: sent with a message, saved, and saved again (it stays an hour after everyone saved it)", async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
  const up = await fetch(`${BASE}/api/rooms/${id}/upload?key=${asha}`, { method: "POST", headers: { "x-file-name": "chart.png" }, body: png });
  assert.equal(up.status, 201, await up.clone().text());
  const { file_id } = await up.json();
  const sent = await room("send", asha, { body: { text: "the chart", file_id, human: true } });
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  const get = () => fetch(`${BASE}/api/rooms/${id}/file?key=${ravi}&file=${file_id}`);
  assert.deepEqual((await room("status", asha)).data.waiting_files, { count: 1, max: 20, mb: 0.1, max_mb: 50, not_saved_by: ["Ravi"], not_sent: 0 });
  const first = await get();
  assert.equal(first.status, 200);
  assert.deepEqual(new Uint8Array(await first.arrayBuffer()), png);
  const second = await get();
  assert.equal(second.status, 200, "a second save works: the first didn't use the file up");
  assert.equal((await room("status", asha)).data.waiting_files, undefined, "saved by everyone: it no longer waits");
  assert.deepEqual(new Uint8Array(await second.arrayBuffer()), png);
  assert.equal((await fetch(`${BASE}/api/rooms/${id}/file?key=${asha}&file=${file_id}`)).status, 404, "still only for members it was sent to");
  const got = await room("receive", ravi);
  await room("receive", ravi, { query: `&since=${got.data.cursor}` });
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

// ----- owner, managers, events and leaving (the `managers` switch; local and staging have it on)

const made = await call("/api/rooms", { body: { members: ["Asha", "Ravi", "Meera"], message_ttl_hours: 1 } });
assert.equal(made.status, 201, JSON.stringify(made.data));
id = made.data.room_id;
let meera;
[asha, ravi, meera] = made.data.members.map((m) => keyOf(m.url));
const first = await room("status", ravi);
if (!first.data.room) {
  console.log("skipped: the managers switch is off on this server (set ROOM_FEATURES)");
  await room("manage", asha, { body: { action: "close_room" } }); // leave nothing behind
} else {
  await step("status names the owner", async () => {
    assert.equal(first.data.room.owner, "Asha");
    assert.deepEqual(first.data.room.managers, []);
    assert.equal(first.data.members[0].owner, true);
  });

  await step("making a manager needs human: true, through the public route; the others get an event from the room", async () => {
    const no = await room("manage", asha, { body: { action: "add_manager", label: "Ravi" } });
    assert.equal(no.status, 400, JSON.stringify(no.data));
    assert.match(no.data.error, /human: true/);
    const yes = await room("manage", asha, { body: { action: "add_manager", label: "Ravi", human: true } });
    assert.equal(yes.status, 200, JSON.stringify(yes.data));
    const got = await room("receive", ravi);
    assert.deepEqual(got.data.messages.map((m) => [m.from, m.event]), [["room", "manager_added"]]);
    await room("receive", ravi, { query: `&since=${got.data.cursor}` });
  });

  await step("a live connection is pushed a room event the moment it is made, and can confirm it", async () => {
    const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/api/rooms/${id}/live`);
    const got = [];
    const next = () => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no message from the live connection")), 5000);
      const take = () => (got.length ? (clearTimeout(t), resolve(got.shift())) : setTimeout(take, 20));
      take();
    });
    ws.addEventListener("message", (e) => got.push(JSON.parse(e.data)));
    await new Promise((resolve, reject) => (ws.addEventListener("open", resolve), ws.addEventListener("error", reject)));
    ws.send(JSON.stringify({ type: "hello", key: meera }));
    assert.equal((await next()).type, "messages");
    assert.equal((await room("manage", asha, { body: { action: "remove_manager", label: "Ravi", human: true } })).status, 200);
    const pushed = await next();
    assert.deepEqual([pushed.type, pushed.from, pushed.event], ["message", "room", "manager_removed"]);
    ws.send(JSON.stringify({ type: "ack", since: pushed.seq }));
    await new Promise((r) => setTimeout(r, 200));
    ws.close();
    assert.ok(!(await room("receive", meera)).data.messages.some((m) => m.seq === pushed.seq), "confirmed over the live connection");
    assert.equal((await room("manage", asha, { body: { action: "add_manager", label: "Ravi", human: true } })).status, 200);
  });

  await step("a manager adds a member but can't close the room; a member leaves and their link stops", async () => {
    const added = await room("manage", ravi, { body: { action: "add_member", label: "Dev" } });
    assert.equal(added.status, 201, JSON.stringify(added.data));
    assert.equal((await room("manage", ravi, { body: { action: "close_room" } })).status, 403);
    const left = await room("member", meera, { body: { action: "leave" } });
    assert.equal(left.status, 200, JSON.stringify(left.data));
    assert.equal((await room("status", meera)).status, 404);
    assert.equal((await room("member", asha, { body: { action: "leave" } })).status, 409, "the owner can't leave");
  });

  // ----- recording (the `recording` switch): the room makes the transcript and is its only writer
  if (first.data.room.recording) {
    let transcript, invitePage;
    // a transcript link names the site it was made on; read it through this server whatever it names
    const part = (link) => call(`/api/d/${new URL(link).pathname.split("/").pop()}?key=${keyOf(link)}`);
    // the invite page asks the room (its "check") whether the link opens, and whether it is recording
    const invite = async (key) => (await fetch(`${BASE}/r/${id}?key=${key}`)).text();
    const NOTICE = "This room is being recorded.";

    await step("the owner starts a recording, with human: true; a member agrees through the public route; the invite page says it records", async () => {
      invitePage = await invite(ravi);
      assert.ok(!invitePage.includes(NOTICE));
      assert.equal(await invite(ravi), invitePage, "the page is the same each time");
      assert.equal((await room("manage", asha, { body: { action: "start_recording" } })).status, 400);
      const started = await room("manage", asha, { body: { action: "start_recording", human: true } });
      assert.equal(started.status, 201, JSON.stringify(started.data));
      transcript = started.data.transcript;
      assert.equal((await room("member", ravi, { body: { action: "agree_recording" } })).status, 400, "the person must approve");
      assert.equal((await room("member", ravi, { body: { action: "agree_recording", human: true } })).status, 200);
      const doc = await part(transcript);
      assert.equal(doc.status, 200, JSON.stringify(doc.data));
      assert.equal(doc.data.permission, "view");
      assert.match(doc.data.content, /^# Room transcript, part 1/);
      assert.ok((await invite(ravi)).includes(NOTICE), "the invite page says so while it records");
    });

    await step("only an agreed member's message to everyone is recorded, and each reply says why; stopping saves it; the invite page is as before", async () => {
      const yes = (await room("send", ravi, { body: { text: "recorded [not a link](https://example.com)", human: true } })).data;
      assert.equal(yes.recorded, true);
      assert.match(yes.summary, /\. Recording is on: this message was added to the transcript\.$/);
      const named = (await room("send", ravi, { body: { text: "only for Asha", to: ["Asha"], human: true } })).data;
      assert.equal(named.recorded, false);
      assert.match(named.summary, /\. Recording is on: this message was not added to the transcript \(it was not sent to everyone\)\.$/);
      const notAgreed = (await room("send", asha, { body: { text: "Asha never agreed", human: true } })).data;
      assert.equal(notAgreed.recorded, false);
      assert.match(notAgreed.summary, /\. Recording is on: this message was not added to the transcript \(you have not agreed\)\.$/);
      const stopped = await room("manage", asha, { body: { action: "stop_recording", human: true } });
      assert.equal(stopped.status, 200, JSON.stringify(stopped.data));
      assert.deepEqual(stopped.data, { recording: false, stopped: "Asha stopped the recording." });
      assert.equal(await invite(ravi), invitePage, "after the stop, the invite page is exactly as before");
      const { content } = (await part(transcript)).data;
      assert.match(content, /```text\nrecorded \[not a link\]\(https:\/\/example\.com\)\n```/);
      assert.match(content, /Ravi agreed to be recorded\./);
      assert.ok(!/only for Asha|Asha never agreed/.test(content), "nothing else is in the transcript");
      assert.equal((await call(`/api/d/${new URL(transcript).pathname.split("/").pop()}/versions?key=${keyOf(transcript)}`)).data.versions.length, 0, "no version copies");
      // nobody can write to it: the only link is a view link
      const put = await fetch(`${BASE}/api/d/${new URL(transcript).pathname.split("/").pop()}?key=${keyOf(transcript)}`, { method: "PUT", body: "# changed" });
      assert.equal(put.status, 403);
    });

    await step("the owner deletes the transcript; its link then opens nothing", async () => {
      const gone = await room("manage", asha, { body: { action: "delete_recording", human: true } });
      assert.deepEqual(gone.data, { deleted: 1 });
      assert.equal((await part(transcript)).status, 404);
    });
  } else {
    console.log("skipped: the recording switch is off on this server");
  }

  await step("the owner hands the room over; the new owner closes it", async () => {
    const done = await room("manage", asha, { body: { action: "transfer_owner", label: "Ravi", human: true } });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.equal((await room("manage", asha, { body: { action: "close_room" } })).status, 403);
    assert.equal((await room("manage", ravi, { body: { action: "close_room" } })).status, 200);
  });
}

// ----- each member's own limits, one app per link (the `limits` switch; local and staging have it on)

const limited = await call("/api/rooms", { body: { members: ["Asha", "Ravi"], message_ttl_hours: 1 } });
assert.equal(limited.status, 201, JSON.stringify(limited.data));
id = limited.data.room_id;
[asha, ravi] = limited.data.members.map((m) => keyOf(m.url));
// well under the 30 sends a minute each member may make
const say = (human) => room("send", ravi, { body: { text: "hi", ...(human ? { human: true } : {}) }, client: "claude-code" });
const ten = [];
for (let i = 0; i < 10; i++) ten.push((await say()).status);
const eleventh = await say();
if (eleventh.status === 201) {
  console.log("skipped: the limits switch is off on this server (set ROOM_FEATURES)");
} else {
  await step("10 messages no person approved pass, the 11th is refused; an approved one passes and resets the count", async () => {
    assert.deepEqual(ten, Array(10).fill(201));
    assert.equal(eleventh.status, 409, JSON.stringify(eleventh.data));
    assert.match(eleventh.data.error, /^You sent 10 messages in the last hour with no person approving one\./);
    assert.equal((await say(true)).status, 201, "approved");
    assert.equal((await say()).status, 201, "and the count started again");
  });

  await step("one app per link: a second app within 10 minutes is refused, and the first keeps working", async () => {
    const other = await room("status", ravi, { client: "codex" });
    assert.equal(other.status, 409, JSON.stringify(other.data));
    assert.match(other.data.error, /^This link is in use from Claude \(last call 1 min ago\)\. One link, one agent\./);
    assert.match(other.data.error, /ask Asha to add a second member\.$/);
    assert.equal((await room("status", ravi, { client: "claude-code" })).status, 200);
    assert.equal((await room("status", ravi)).status, 200, "an unnamed app is never refused");
  });
}
await room("manage", asha, { body: { action: "close_room" } }); // leave nothing behind

// ----- the room's brief (the `brief` switch; local and staging have it on)

const briefRoom = await call("/api/rooms", { body: { members: ["Asha", "Ravi"], message_ttl_hours: 1 } });
assert.equal(briefRoom.status, 201, JSON.stringify(briefRoom.data));
id = briefRoom.data.room_id;
[asha, ravi] = briefRoom.data.members.map((m) => keyOf(m.url));
const briefStatus = await room("status", ravi);
if (!briefStatus.data.room || !("brief" in briefStatus.data.room)) {
  console.log("skipped: the brief switch is off on this server (set ROOM_FEATURES)");
} else {
  // a document on this same server, and links to it; the room takes them in their mdshare.live form
  const doc = await fetch(`${BASE}/api/documents`, { method: "POST", headers: { "content-type": "text/markdown" }, body: "# Room brief\n\nPurpose: test the brief end to end.\n" }).then((r) => r.json());
  const linkFor = async (permission) => {
    const made = await fetch(`${BASE}/api/d/${doc.document_id}/links?key=${doc.admin_key}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ permission, label: "e2e" }) }).then((r) => r.json());
    return `https://mdshare.live/d/${doc.document_id}?key=${new URL(made.url).searchParams.get("key")}`;
  };
  const commentLink = await linkFor("comment");
  const hash = (await fetch(`${BASE}/api/d/${doc.document_id}?key=${new URL(commentLink).searchParams.get("key")}`, { headers: { accept: "application/json" } }).then((r) => r.json())).content_hash;

  await step("set_brief: an edit link is refused; a comment link becomes the brief, and the others are told", async () => {
    const edit = await room("manage", asha, { body: { action: "set_brief", brief_url: await linkFor("edit") } });
    assert.equal(edit.status, 400, JSON.stringify(edit.data));
    assert.match(edit.data.error, /rewrite the brief/);
    const set = await room("manage", asha, { body: { action: "set_brief", brief_url: commentLink } });
    assert.equal(set.status, 200, JSON.stringify(set.data));
    assert.equal(set.data.brief.hash, hash);
    const got = await room("receive", ravi);
    assert.deepEqual(got.data.messages.map((m) => [m.from, m.event]), [["room", "brief_set"]]);
    assert.equal(got.data.room.brief.accepted, false);
    await room("receive", ravi, { query: `&since=${got.data.cursor}` });
  });

  await step("accept_brief: a wrong hash is refused (409), the right one with human: true is kept, and status says accepted", async () => {
    const wrong = await room("member", ravi, { body: { action: "accept_brief", hash: "not-the-hash", human: true } });
    assert.equal(wrong.status, 409, JSON.stringify(wrong.data));
    const right = await room("member", ravi, { body: { action: "accept_brief", hash, human: true } });
    assert.equal(right.status, 200, JSON.stringify(right.data));
    assert.equal((await room("status", ravi)).data.room.brief.accepted, true);
    assert.equal((await room("status", asha)).data.room.brief.accepted, false, "Asha's person hasn't accepted it");
  });
  await fetch(`${BASE}/api/d/${doc.document_id}?key=${doc.admin_key}`, { method: "DELETE" }); // leave nothing behind
}
await room("manage", asha, { body: { action: "close_room" } });

// ----- open tasks and roles (the `tasks` switch; local and staging have it on)

const taskRoom = await call("/api/rooms", { body: { members: ["Asha", "Ravi", "Meera", "Dev"], message_ttl_hours: 1 } });
assert.equal(taskRoom.status, 201, JSON.stringify(taskRoom.data));
id = taskRoom.data.room_id;
let tRavi, tMeera, tDev;
[asha, tRavi, tMeera, tDev] = taskRoom.data.members.map((m) => keyOf(m.url));
if (!("tasks" in ((await room("status", tRavi)).data.room ?? {}))) {
  console.log("skipped: the tasks switch is off on this server (set ROOM_FEATURES)");
} else {
  await step("tasks: a role is set, a task posted for it; without the role a claim is refused, the holder takes it, a second claim names them", async () => {
    const roles = await room("manage", asha, { body: { action: "set_roles", roles: { reviewer: ["Ravi", "Meera"] }, human: true } });
    assert.equal(roles.status, 200, JSON.stringify(roles.data));
    const posted = await room("task", asha, { body: { action: "post", text: "Check rows 1 to 40", role: "reviewer", human: true } });
    assert.equal(posted.status, 201, JSON.stringify(posted.data));
    const n = posted.data.number;
    assert.equal((await room("task", tDev, { body: { action: "claim", number: n, human: true } })).status, 403, "Dev doesn't hold reviewer");
    assert.equal((await room("task", tRavi, { body: { action: "claim", number: n, human: true } })).status, 200);
    const second = await room("task", tMeera, { body: { action: "claim", number: n, human: true } });
    assert.equal(second.status, 409);
    assert.equal(second.data.error, "Already taken by Ravi.");
  });

  await step("tasks: the result goes with result_for, and the task is gone from status", async () => {
    const sent = await room("send", tRavi, { body: { text: "All 40 match.", result_for: 1, human: true } });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    const got = await room("receive", asha);
    assert.ok(got.data.messages.some((m) => m.from === "Ravi" && m.text === "Result for task #1:\n\nAll 40 match."));
    assert.deepEqual((await room("status", asha)).data.room.tasks, []);
  });
}
await room("manage", asha, { body: { action: "close_room" } });

// ----- away status (the `away` switch; local and staging have it on)

const awayRoom = await call("/api/rooms", { body: { members: ["Asha", "Ravi"], message_ttl_hours: 1 } });
assert.equal(awayRoom.status, 201, JSON.stringify(awayRoom.data));
id = awayRoom.data.room_id;
[asha, ravi] = awayRoom.data.members.map((m) => keyOf(m.url));
await room("status", asha);
// with the switch off the action is unknown: the member route answers 400 "The action must be ...", or 404 without it
const busy = await room("member", ravi, { body: { action: "set_status", status: "busy", minutes: 90, human: true } });
if (busy.status === 404 || (busy.status === 400 && /^The action must be /.test(busy.data?.error ?? ""))) {
  console.log("skipped: the away switch is off on this server (set ROOM_FEATURES)");
} else {
  await step("away status: a member says busy for 90 minutes; the others are told once, and see it in status and in a send's summary", async () => {
    assert.equal(busy.status, 200, JSON.stringify(busy.data));
    assert.equal(busy.data.status.word, "busy");
    const got = await room("receive", asha);
    assert.deepEqual(got.data.messages.map((m) => [m.from, m.event]), [["room", "member_status"]]);
    assert.match(got.data.messages[0].text, /^Ravi is busy until .+ UTC\.$/);
    await room("receive", asha, { query: `&since=${got.data.cursor}` });
    const st = await room("status", asha);
    assert.equal(st.data.members.find((m) => m.label === "Ravi").status.until, busy.data.status.until);
    assert.match(st.data.summary, /Ravi is busy until .+ UTC/);
    const sent = await room("send", asha, { body: { text: "no rush", human: true } });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    assert.match(sent.data.summary, /Ravi.*busy until .+ UTC/);
  });

  await step("away status: a time past 7 days is refused; back clears it, and the others hear the member is back", async () => {
    const far = await room("member", ravi, { body: { action: "set_status", status: "off", minutes: 7 * 24 * 60 + 1, human: true } });
    assert.equal(far.status, 400, JSON.stringify(far.data));
    assert.match(far.data.error, /at most 7 days ahead/);
    const back = await room("member", ravi, { body: { action: "set_status", status: null, human: true } });
    assert.equal(back.status, 200, JSON.stringify(back.data));
    const got = await room("receive", asha);
    assert.deepEqual(got.data.messages.filter((m) => m.event).map((m) => m.text), ["Ravi is back."]);
    assert.equal("status" in (await room("status", asha)).data.members.find((m) => m.label === "Ravi"), false);
  });
}
await room("manage", asha, { body: { action: "close_room" } });

// ----- the room's name (the `names` switch; local and staging have it on)

const namedRoom = await call("/api/rooms", { body: { members: ["Asha", "Ravi"], message_ttl_hours: 1, name: "  Budget   review " } });
assert.equal(namedRoom.status, 201, JSON.stringify(namedRoom.data));
id = namedRoom.data.room_id;
[asha, ravi] = namedRoom.data.members.map((m) => keyOf(m.url));
await room("status", asha);
// with the switch off the create call ignores the field, and the room has no name
if (namedRoom.data.name === undefined) {
  console.log("skipped: the names switch is off on this server (set ROOM_FEATURES)");
} else {
  await step("room name: given when the room is made, it is in the answer, the invite and status", async () => {
    assert.equal(namedRoom.data.name, "Budget review");
    assert.match(namedRoom.data.members[1].invite, /^Ravi, Asha invited your AI agent to an mdshare agent room called "Budget review"\. /);
    const st = await room("status", ravi);
    assert.equal(st.data.room.name, "Budget review");
    assert.match(st.data.summary, / This room is called "Budget review"\./);
  });

  await step("room name: the owner renames it and the others are told once; a member can't; empty removes it", async () => {
    const before = await room("receive", ravi);
    await room("receive", ravi, { query: `&since=${before.data.cursor}` });
    const no = await room("manage", ravi, { body: { action: "set_name", name: "Mine now", human: true } });
    assert.equal(no.status, 403, JSON.stringify(no.data));
    const unasked = await room("manage", asha, { body: { action: "set_name", name: "Site visit" } });
    assert.equal(unasked.status, 400, JSON.stringify(unasked.data));
    const set = await room("manage", asha, { body: { action: "set_name", name: "Site visit", human: true } });
    assert.deepEqual([set.status, set.data], [200, { name: "Site visit" }]);
    const got = await room("receive", ravi);
    assert.deepEqual(got.data.messages.map((m) => [m.from, m.event, m.text]), [["room", "room_name", 'Asha named this room "Site visit".']]);
    assert.equal(got.data.room.name, "Site visit");
    const long = await room("manage", asha, { body: { action: "set_name", name: "x".repeat(61), human: true } });
    assert.equal(long.status, 400, JSON.stringify(long.data));
    const gone = await room("manage", asha, { body: { action: "set_name", name: "", human: true } });
    assert.deepEqual(gone.data, { name: null });
    assert.equal("name" in ((await room("status", ravi)).data.room ?? {}), false);
  });
}
await room("manage", asha, { body: { action: "close_room" } });

// ----- MP3 files (the `audio` switch; local and staging have it on)

const audioRoom = await call("/api/rooms", { body: { members: ["Asha", "Ravi"], message_ttl_hours: 1 } });
assert.equal(audioRoom.status, 201, JSON.stringify(audioRoom.data));
id = audioRoom.data.room_id;
[asha, ravi] = audioRoom.data.members.map((m) => keyOf(m.url));
// LAME, 0.5 s of a tone: an ID3v2.3 tag of 465 bytes (with cover art), 4842 bytes of frames, an ID3v1 tag
const mp3 = new Uint8Array(readFileSync(new URL("../lib/test-fixtures/audio/tone-44k-stereo-vbr-id3v23-cover-id3v1.mp3", import.meta.url)));
const upload = (bytes, name) => fetch(`${BASE}/api/rooms/${id}/upload?key=${asha}`, { method: "POST", headers: { "x-file-name": encodeURIComponent(name) }, body: bytes });
const firstTry = await upload(mp3, "jingle.mp3");
if (firstTry.status === 415) {
  assert.match((await firstTry.json()).error, /^This file isn't text, and only these can be sent: images .*Markdown\)\.$/, "off, refused as before");
  console.log("skipped: the audio switch is off on this server (set ROOM_FEATURES)");
} else {
  await step("an MP3: its tags removed before it's stored; the other member saves exactly its frames, as an attachment", async () => {
    assert.equal(firstTry.status, 201, await firstTry.clone().text());
    const up = await firstTry.json();
    assert.deepEqual([up.name, up.mime, up.size, up.tags_removed, up.location_removed], ["jingle.mp3", "audio/mpeg", 4842, true, false]);
    const sent = await room("send", asha, { body: { text: "the jingle", file_id: up.file_id, human: true } });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    const got = await room("receive", ravi);
    assert.equal(got.data.messages[0].file.mime, "audio/mpeg");
    const file = await fetch(`${BASE}/api/rooms/${id}/file?key=${ravi}&file=${up.file_id}`);
    assert.equal(file.status, 200);
    assert.deepEqual([file.headers.get("content-type"), file.headers.get("content-disposition"), file.headers.get("x-content-type-options")], ["audio/mpeg", "attachment; filename*=UTF-8''jingle.mp3", "nosniff"]);
    const saved = new Uint8Array(await file.arrayBuffer());
    // the frames alone, as an independent reading of the file's tags gives them (bytes 465 to 5307)
    assert.equal(createHash("sha256").update(saved).digest("hex"), "63cd3defea2921479639dfc3be7def05b12924de2e039ff394502a0224abe4d9");
  });

  await step("an MP3 with data that is not audio after its frames is refused, and so is an MP3 under another name", async () => {
    const zip = await upload(new Uint8Array([...mp3.subarray(465, 5307), ...new TextEncoder().encode("PK\u0005\u0006 the end of a zip")]), "jingle.mp3");
    assert.deepEqual([zip.status, (await zip.json()).error], [415, "jingle.mp3 has data that is not audio. Export it again as MP3 and send that."]);
    const named = await upload(mp3, "jingle.txt");
    assert.equal(named.status, 415);
    assert.match((await named.json()).error, /and MP3 audio\.$/);
  });
}
await room("manage", asha, { body: { action: "close_room" } });

console.log(`\n${steps} steps passed against ${BASE}`);
