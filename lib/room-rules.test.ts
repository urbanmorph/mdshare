// Rules the agent rooms code must keep, checked mechanically so a change can't break them quietly
// (CLAUDE.md, "Agent rooms: rules"). Each test names the bug it prevents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ROOM, Room, type Sql } from "./room.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";
import { ALL_FEATURES, NO_FEATURES } from "./room-features.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const T0 = Date.UTC(2026, 11, 17, 9);

type Frozen = { at: number; keys: Record<string, string>; schema: string[]; rows: Record<string, Record<string, unknown>[]> };

/** A database holding a room exactly as an older schema version stored it (lib/test-fixtures). */
function frozenRoom(version: number) {
  const f = JSON.parse(read(`./test-fixtures/room-v${version}.json`)) as Frozen;
  const d = new DatabaseSync(":memory:");
  for (const sql of f.schema) d.exec(sql);
  for (const [table, rows] of Object.entries(f.rows)) {
    for (const row of rows) {
      const cols = Object.keys(row);
      d.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...(Object.values(row) as never[]));
    }
  }
  return { d, f };
}

// ----- rooms made before a schema change

test("a room stored by schema version 3 still opens: members, waiting messages, cursors and the document", async () => {
  const { d, f } = frozenRoom(3);
  const room = new Room(sqlite(d));
  assert.equal(room.exists(), true);
  const now = f.at + 60_000;
  const [sathya, ravi, meera] = await Promise.all(["Sathya", "Ravi", "Meera"].map(async (n) => room.member(await hashToken(f.keys[n]))));
  assert.ok(sathya && ravi && meera);

  const st = room.status(ravi, now);
  assert.deepEqual(st.members.map((m) => [m.label, m.creator ?? false]), [["Sathya", true], ["Ravi", false], ["Meera", false]]);
  assert.equal(st.doc_url, "https://mdshare.live/d/abcdefghij?key=viw_0123456789abcdefghijklmnopqrstuv");

  // Meera never confirmed anything; Ravi confirmed message 1, so only message 3 waits for him
  assert.deepEqual(room.receive(meera, 0, now).messages.map((m) => [m.seq, m.from, m.text]), [[1, "Sathya", "first, to everyone"], [3, "Sathya", "third, to everyone"]]);
  assert.deepEqual(room.receive(ravi, 1, now).messages.map((m) => m.seq), [3]);
  assert.deepEqual(room.receive(sathya, 0, now).messages.map((m) => [m.seq, m.text]), [[2, "second, only to Sathya"]]);
  // and it keeps working: a new message is delivered
  const sent = room.send(ravi, "after the upgrade", undefined, now, true);
  assert.deepEqual(sent.to, ["Sathya", "Meera"]);
});

// A deploy can be rolled back. Older code then opens rooms that newer code already upgraded. If it
// wrote its own, lower, version number, the newer code would run its upgrade a second time on the
// next deploy, and "ALTER TABLE ... ADD COLUMN" fails on a column that is already there: the room
// would answer 500 for ever.
test("opening a room never lowers its schema version", () => {
  const d = new DatabaseSync(":memory:");
  const first = new Room(sqlite(d));
  first.create("r1", [{ label: "A", keyHash: "h0" }, { label: "B", keyHash: "h1" }], 3_600_000, T0);
  const current = Number((d.prepare("SELECT v FROM kv WHERE k = 'schema'").get() as { v: number }).v);
  d.prepare("UPDATE kv SET v = ? WHERE k = 'schema'").run(current + 5); // as code five versions newer left it
  const again = new Room(sqlite(d)); // the room wakes under this (older) code
  assert.equal(again.exists(), true);
  assert.equal(Number((d.prepare("SELECT v FROM kv WHERE k = 'schema'").get() as { v: number }).v), current + 5);
});

// ----- one call, one unit

// lib/room.ts is synchronous on purpose: a Durable Object runs one request at a time, and SQL with
// no wait in between commits as one unit. One `await` inside it would let another request run in
// the middle of a send or a confirm. Waiting on the database belongs in lib/room-api.ts and the
// Durable Object, which look at the room again after each wait.
// The room's code is split over lib/room*.ts files that room.ts imports (lib/room-text.ts, say): each
// of them is checked whole, and so is every room*.ts file they import, found by reading the imports.
// From any other local module room.ts imports (lib/tokens.ts), only the names it takes are checked.
test("lib/room.ts never waits: no async, await, Promise or .then", () => {
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // comments may say "await"
  // the keyword, not the member state "async"
  const waits = { "an async function": /\basync\s*(function\b|\*|\(|[A-Za-z_$][\w$]*\s*[(=])/, await: /\bawait\s/, Promise: /\bPromise\b/, ".then(": /\.then\s*\(/ };
  // the local modules a file loads at run time ("import type" and "export type" are erased), with the names it takes
  const imports = (code: string) =>
    [...code.matchAll(/^\s*(?:import|export)\s+(?!type\s)([^;"]*?)\s*from\s*"(\.\.?\/[^"]+)"|^\s*import\s*"(\.\.?\/[^"]+)"/gm)].map((m) => ({
      path: m[2] ?? m[3],
      names: /^\{([^}]*)\}$/.test(m[1] ?? "")
        ? m[1].slice(1, -1).split(",").map((s) => s.trim()).filter((s) => s && !s.startsWith("type ")).map((s) => s.split(/\s+as\s+/)[0])
        : null, // a default, namespace or side-effect import: the whole module
    }));
  const room = (path: string) => /^\.\/room[^/]*\.ts$/.test(path); // lib/room*.ts, the room's own code
  const checked: string[] = [];
  const queue = ["./room.ts"];
  while (queue.length) {
    const file = queue.shift()!;
    if (checked.includes(file)) continue;
    checked.push(file);
    const code = strip(read(file));
    for (const [what, pattern] of Object.entries(waits)) {
      assert.equal(pattern.test(code), false, `lib/${file.slice(2)} must stay synchronous, but it contains ${what}`);
    }
    for (const { path, names } of imports(code)) {
      if (room(path)) queue.push(path);
      else if (names === null) assert.fail(`lib/${file.slice(2)} loads all of ${path}: import the names it needs, so they can be checked`);
      else {
        const other = strip(read(path));
        for (const name of names) {
          assert.doesNotMatch(other, new RegExp(`\\basync\\s+function\\s*\\*?\\s*${name}\\b|\\b${name}\\s*=\\s*async\\b`), `lib/${file.slice(2)} imports ${name} from ${path}, which waits`);
        }
      }
    }
  }
  assert.ok(checked.length > 1, `the room's own modules were found: ${checked.join(", ")}`);
});

// ----- nothing dropped between the public route and the room

// The public route forwards only the fields it names (so a caller can never set a new member's key,
// say). A field the room reads but the route doesn't name arrives as undefined, with no error.
test("every field a host, member, task or send action reads is one the public route forwards", () => {
  const api = read("./room-api.ts");
  const route = read("../src/pages/api/rooms/[id]/[action].ts");
  const between = (text: string, from: string, to?: string) => text.slice(text.indexOf(from), to ? text.indexOf(to) : undefined);
  const fieldsRead = (code: string) => new Set([...code.matchAll(/\bb\.([a-z_]+)\b/g)].map((m) => m[1]));
  const fieldsSent = (code: string) => new Set([...code.matchAll(/^\s*(?:\.\.\.\(.*\{ )?([a-z_]+):/gm)].map((m) => m[1]));
  // [what reads the body in lib/room-api.ts, what forwards it in the public route]
  const pairs: [string, Set<string>, Set<string>, number][] = [
    ["manage", fieldsRead(between(api, "function manageOwners(")), fieldsSent(between(route, "function manageBody(", "function memberBody(")), 5],
    ["member", fieldsRead(between(api, "function member(", "function manageOwners(")), fieldsSent(between(route, "function memberBody(")), 1],
    ["send", fieldsRead(between(api, "function sendMessage(", "function task(")), fieldsSent(between(read("./room-bodies.ts"), "export function sendBody(")), 5],
    ["task", fieldsRead(between(api, "function task(", "function member(")), fieldsSent(between(route, "function taskBody(", "function manageBody(")), 6],
  ];
  for (const [name, readByRoom, forwarded, atLeast] of pairs) {
    assert.ok(readByRoom.size >= atLeast && forwarded.size >= atLeast, `${name}: both functions were found and read`);
    const dropped = [...readByRoom].filter((f) => !forwarded.has(f));
    assert.deepEqual(dropped, [], `${name}() reads ${dropped.join(", ")}, which the public route doesn't forward`);
  }
});

// A feature that is switched off leaves no trace: its daily cap must not count, or refuse, calls to an
// action that isn't there.
test("the daily cap on new recordings applies only where recording is switched on", () => {
  const route = read("../src/pages/api/rooms/[id]/[action].ts");
  const line = route.split("\n").find((l) => l.includes('"start_recording"') && l.includes("const starting"));
  assert.ok(line, "the check was found");
  assert.match(line!, /recordingOn\(\) &&/);
  // and nothing about the cap runs unless `starting`
  for (const l of route.split("\n").filter((x) => x.includes("room-recording-daily"))) assert.ok(route.slice(0, route.indexOf(l)).lastIndexOf("if (starting") > 0, l);
  assert.match(route, /const recordingOn = \(\) => roomFeatures\(.*ROOM_FEATURES\)\.has\("recording"\)/);
});

// ----- what a call costs

// Each room call runs a handful of SQL statements in the room's own storage. The count grows with
// what a call checks (owner, roles, recording, limits), so it is capped here: a change that makes a
// call much heavier, or adds a query per member or per message, has to raise the cap on purpose.
for (const [mode, features] of [["every switch off", NO_FEATURES], ["every switch on", ALL_FEATURES]] as const)
test(`a room call stays within its SQL statement budget, with 8 members (${mode})`, () => {
  let n = 0;
  const inner = sqlite();
  const sql: Sql = { exec: (q, ...b) => (n++, inner.exec(q, ...b)) };
  const room = new Room(sql, features);
  room.create("r1", ["A", "B", "C", "D", "E", "F", "G", "H"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  const a = room.member("h0")!;
  const b = room.member("h1")!;
  // with the brief switch on, a room that has a brief (accepted by nobody): its real cost
  if (features.has("brief")) room.setBrief(a, { url: "https://mdshare.live/d/brief01?key=cmt_" + "c".repeat(32), doc_id: "brief01", link_id: "L1", state: "ok", hash: "h1", bytes: 900, expires_at: null }, T0);
  const cost = (f: () => unknown) => ((n = 0), f(), n);
  room.send(a, "the first send also records the sender", undefined, T0 + 1);
  const sent = cost(() => room.send(a, "hello", undefined, T0 + 2));
  const got = cost(() => room.receive(b, 0, T0 + 3));
  const status = cost(() => room.status(b, T0 + 4));
  const swept = cost(() => room.expire(T0 + 5));
  // measured on 17 Dec 2026: send 30, receive 13, status 8, expire 6. With the owner record (18 Dec):
  // send 32, receive 14, status 9, expire 7; one more each with the managers switch on
  assert.ok(sent <= 45, `send ran ${sent} statements (budget 45)`);
  assert.ok(got <= 20, `receive ran ${got} statements (budget 20)`);
  // 27 Dec 2026: 12 raised to 13 on purpose, for the one read of the files that are waiting
  assert.ok(status <= 13, `status ran ${status} statements (budget 13)`);
  assert.ok(swept <= 10, `expire ran ${swept} statements (budget 10)`);
});

// The test above measures a quiet room. This one measures a room with every feature in use at once: a
// brief one member accepted, a recording both speakers agreed to, roles, an open task and a claimed one.
// Found missing by the review of the whole branch, which measured status at 13 and a task's result at 48.
test("a room call stays within its SQL statement budget with every feature in use at once", () => {
  let n = 0;
  const inner = sqlite();
  const sql: Sql = { exec: (q, ...b) => (n++, inner.exec(q, ...b)) };
  const room = new Room(sql, ALL_FEATURES);
  room.create("r2", ["A", "B", "C", "D", "E", "F", "G", "H"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  const a = room.member("h0")!;
  const b = room.member("h1")!;
  room.setBrief(a, { url: "https://mdshare.live/d/brief01?key=cmt_" + "c".repeat(32), doc_id: "brief01", link_id: "L1", state: "ok", hash: "h1", bytes: 900, expires_at: null }, T0);
  room.acceptBrief(b, "h1", true, T0);
  const { gen } = room.startRecording(a, true, T0);
  room.startDone(gen, a, { content_hash: "h", bytes: 100 }, T0);
  room.agreeRecording(a, true, T0);
  room.agreeRecording(b, true, T0);
  room.setRoles(a, { reviewer: ["B", "C"], writer: ["D"] }, true, T0);
  room.postTask(a, "for a reviewer", "reviewer", 60, true, T0);
  room.postTask(a, "for anyone", null, 60, true, T0);
  room.postTask(a, "another", null, 60, true, T0);
  room.claimTask(b, 1, true, T0);
  // away status (piece 7): three members said they may be slow; one of them has passed
  room.setStatus(b, "busy", null, 120, true, T0);
  room.setStatus(room.member("h2")!, "away", null, 60 * 24, true, T0);
  room.setStatus(room.member("h3")!, "off", null, 2, true, T0 - 3 * 60_000);
  // the room's name (piece 9): read with the brief and the roles, so it costs no statement of its own
  room.setName(a, "Budget review", true, T0);
  room.status(b, T0); // B has checked in
  // a full room of files, each waiting for everyone: status reads them in one statement
  for (let i = 0; i < ROOM.maxFiles; i++) {
    room.addFile(a, { id: `f${i}`, name: "a.png", mime: "image/png", size: 10, note: null }, T0);
    room.send(a, "", undefined, T0, true, `f${i}`);
  }
  const cost = (f: () => unknown) => ((n = 0), f(), n);
  const counts = {
    send: cost(() => room.send(a, "recorded", undefined, T0 + 2, true)),
    result: cost(() => room.send(b, "done", undefined, T0 + 3, true, null, 1)),
    receive: cost(() => room.receive(b, 0, T0 + 4)),
    status: cost(() => room.status(b, T0 + 5)),
    expire: cost(() => room.expire(T0 + 6)),
    nextWake: cost(() => room.nextWake(T0 + 7)),
  };
  // measured on 18 Dec 2026: send 43, a task's result 48, receive 17, status 13, expire 8, nextWake 9.
  // The budgets for status and for a result are raised here on purpose: this room is the worst case,
  // and each statement is a point read in the room's own storage.
  const budget = { send: 45, result: 52, receive: 20, status: 14, expire: 10, nextWake: 10 };
  for (const [call, max] of Object.entries(budget)) {
    assert.ok(counts[call as keyof typeof counts] <= max, `${call} ran ${counts[call as keyof typeof counts]} statements (budget ${max}); all: ${JSON.stringify(counts)}`);
  }
});

// ----- after a wait, look again

// Reading a request's body is a wait, and other requests run during it. A member found before that
// wait may be removed by the time it ends; acting for them afterwards would let a removed member's
// call go through. So the body is read first, and the member is looked up after it.
test("a member removed while their request's body is still arriving doesn't get to act", async () => {
  const { roomRequest } = await import("./room-api.ts");
  const room = new Room(sqlite());
  const keys = ["mbr_host", "mbr_ravi", "mbr_meera"];
  const members = await Promise.all(keys.map(async (k, i) => ({ label: ["Sathya", "Ravi", "Meera"][i], key_hash: await hashToken(k) })));
  await roomRequest(room, "r1", new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: "r1", ttl_ms: 3_600_000, members }) }), T0);
  const post = (action: string, key: string, body: unknown) =>
    new Request(`https://room/${action}`, { method: "POST", headers: { "x-room-key": key }, body: JSON.stringify(body) });

  // Ravi's send: its body arrives only when we say so
  let arrive!: () => void;
  let reading!: () => void;
  const arrived = new Promise<void>((r) => (arrive = r));
  const atBodyRead = new Promise<void>((r) => (reading = r));
  const slow = post("send", "mbr_ravi", { text: "sent while being removed" });
  Object.assign(slow, { json: async () => (reading(), await arrived, { text: "sent while being removed" }) });
  const sending = roomRequest(room, "r1", slow, T0 + 1000);
  await atBodyRead; // it is waiting on the body read

  const removed = await roomRequest(room, "r1", post("manage", "mbr_host", { action: "remove_member", label: "Ravi" }), T0 + 2000);
  assert.equal(removed.status, 200);
  arrive();
  assert.equal((await sending).status, 404);
  assert.equal(room.pendingCount(), 0, "nothing from the removed member was stored");
});

// ----- both MCP servers say the same thing

// Wording both servers show agents lives once, in mcp/src/room-format.js. A copy typed into one server
// drifts from the other at its next edit, and an agent then reads two versions of one rule.
test("the wording both MCP servers share comes from mcp/src/room-format.js: no server types it again", async () => {
  const f = await import("../mcp/src/room-format.js");
  const servers = ["./hosted-mcp.ts", "../mcp/src/core.js", "../mcp/src/store.js", "../mcp/src/rooms-store.js", "../mcp/src/tools.js", "../mcp/src/handlers.js", "../mcp/src/server.js", "../mcp/src/cli.js"].map((p) => [p, read(p)] as const);
  const shared = [
    f.ROOM_STATUS_DESCRIPTION, f.RECEIVE_DESCRIPTION, f.NOT_A_ROOM_LINK, f.FILE_ID_PROP?.description, f.FILE_NOT_WAITING, f.HUMAN_RULE, f.OTHERS_WORDS,
    f.BAD_SINCE, f.BAD_FILE_ID, f.REPLY_IS_APPROVAL, f.PASS_AS_LINK,
    // send_message's description, the parts around what each server says about files
    ...f.sendDescription({ attach: "\0", after: "\0" }).split("\0").filter(Boolean),
    ...Object.values(f.SHARED_ROOM_TOOLS ?? {}).flatMap((t) => [t.title, t.description]),
  ];
  assert.equal(shared.length, 23, "every shared text is listed");
  for (const text of shared) {
    assert.ok(typeof text === "string" && text.length > 15, `room-format.js exports it: ${String(text)}`);
    // as it is, and as a double-quoted literal writes it
    for (const [path, src] of servers) {
      assert.ok(!src.includes(text) && !src.includes(JSON.stringify(text).slice(1, -1)), `${path} types out "${text.slice(0, 60)}…": import it from room-format.js`);
    }
  }
});

// A tool both servers define alike tells an agent the same thing in each: its words, its fields and its
// hints (an agent may retry a tool marked idempotent). Only the room field differs, and the hosted
// server's openWorldHint and title.
test("the switched room tools both servers share are the same in each, but for the room field", async () => {
  const { SHARED_ROOM_TOOLS } = await import("../mcp/src/room-format.js");
  const { toolsFor: hostedTools } = await import("./hosted-mcp.ts");
  const { toolsFor: packageTools } = await import("../mcp/src/core.js");
  type Tool = { name: string; description: string; annotations: Record<string, boolean>; inputSchema: { properties: Record<string, unknown>; required: string[] } };
  const hosted = hostedTools(ALL_FEATURES) as Tool[];
  const pkg = packageTools(new Set(ALL_FEATURES)) as Tool[];
  const without = <T extends object>(o: T, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
  for (const name of Object.keys(SHARED_ROOM_TOOLS)) {
    const h = hosted.find((t) => t.name === name)!;
    const p = pkg.find((t) => t.name === name)!;
    assert.ok(h && p, `${name} is in both servers`);
    assert.equal(h.description, p.description, name);
    assert.deepEqual(without(h.annotations, "openWorldHint"), p.annotations, `${name}: the same hints`);
    assert.deepEqual(without(h.inputSchema.properties, "link"), without(p.inputSchema.properties, "room"), `${name}: the same fields`);
    assert.deepEqual(h.inputSchema.required.filter((r) => r !== "link"), p.inputSchema.required.filter((r) => r !== "room"), name);
  }
});

// Seen with Codex: told "if it asks for a check, do it and reply in the room", it found the answer and
// would not send it, or sent it without human: true. A user's request to reply is their approval.
test("both servers say a user's request to reply is approval, in the instructions and in send_message's human", async () => {
  const f = await import("../mcp/src/room-format.js");
  const { INSTRUCTIONS, toolsFor: hostedTools } = await import("./hosted-mcp.ts");
  const pkg = await import("../mcp/src/core.js");
  for (const features of [NO_FEATURES, ALL_FEATURES]) {
    const set = new Set(features);
    for (const text of [f.withLimits(INSTRUCTIONS, features), pkg.serverInstructions(set)]) {
      assert.ok(text.includes(`set human: true only when your user typed or approved that message. ${f.REPLY_IS_APPROVAL}`), "beside the rule it explains");
    }
    for (const tools of [hostedTools(features), pkg.toolsFor(set)] as { name: string; inputSchema: { properties: { human: { description: string } } } }[][]) {
      const human = tools.find((t) => t.name === "send_message")!.inputSchema.properties.human.description;
      assert.ok(human.startsWith(`true only when your user typed this message or approved it just now. ${f.REPLY_IS_APPROVAL} `), human);
    }
  }
});

// The shapes of a room id, a document id and a key are written once in lib/ (room.ts) and once in the
// npm package (room-format.js). Each parser keeps its own rules; it takes the shapes from there.
test("the id and key shapes are written once in lib/ and once in the npm package", () => {
  for (const path of ["./hosted-mcp.ts", "./report-review.ts"]) assert.doesNotMatch(read(path), /\{6,32\}/, `${path}: use ROOM_ID from lib/room.ts`);
  for (const path of ["../mcp/src/core.js", "../mcp/src/store.js", "../mcp/src/rooms-store.js", "../mcp/src/tools.js", "../mcp/src/handlers.js", "../mcp/src/cli.js", "../mcp/src/server.js"]) {
    assert.doesNotMatch(read(path), /\{6,32\}|\{16,64\}/, `${path}: use the shapes in room-format.js`);
  }
});
