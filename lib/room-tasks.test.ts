// Piece 4 (spec §3, B2-B4): open tasks and roles, behind the `tasks` switch. Nothing here waits on the
// database: every step is one synchronous room call. Calls go through the room's API (roomRequest), as a
// real call does, except where many calls in a row would meet the per-minute rate limit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, RoomError, parseCreate, type Member, type Sql } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { roomFeatures, NO_FEATURES, ALL_FEATURES, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";
import { formatManage } from "../mcp/src/room-format.js";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;
const DAY = 86400_000;
const TASKS = roomFeatures("managers,tasks");
const NEEDS_PERSON = "Ask your user first. Once they approve, call again with human: true.";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Who = "Asha" | "Ravi" | "Meera" | "Dev";

let rooms = 0;
/** A room of Asha (its owner), Ravi, Meera and Dev. What the room pushed is recorded. */
async function newRoom(features: RoomFeatures = TASKS) {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), features);
  const id = `task${++rooms}`; // its own id: the per-member rate limits are keyed by room
  const keys: Record<Who, string> = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera", Dev: "mbr_dev" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const pushed: number[] = [];
  const effects: Effects = { delivered: (seq) => void pushed.push(seq), removed() {}, closed: async () => {} };
  const raw = (action: string, who: Who, body?: unknown, now = T0) =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "x-room-key": keys[who] },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      now,
      effects
    );
  const created = await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 7 * DAY, members }) }), T0, effects);
  assert.equal(created.status, 201);
  const call = async (action: string, who: Who, body?: unknown, now = T0) => {
    const res = await raw(action, who, body, now);
    return { status: res.status, data: (await res.json().catch(() => ({}))) as Json };
  };
  const task = (who: Who, body: Json, now = T0) => call("task", who, body, now);
  const post = (who: Who, text: string, more: Json = {}, now = T0) => task(who, { action: "post", text, ...more }, now);
  const claim = (who: Who, number: number, now = T0) => task(who, { action: "claim", number, human: true }, now);
  const roles = (who: Who, r: Json, now = T0) => call("manage", who, { action: "set_roles", roles: r, human: true }, now);
  const status = async (who: Who, now = T0) => (await call("status", who, undefined, now)).data;
  const member = async (who: Who) => room.member(await hashToken(keys[who])) as Member;
  return { d, room, call, task, post, claim, roles, status, member, pushed, raw };
}
const kv = (d: DatabaseSync, k: string) => (d.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: unknown } | undefined)?.v ?? null;
const taskRows = (d: DatabaseSync) => d.prepare("SELECT number, poster, role, claimer FROM tasks ORDER BY number").all() as Json[];
/** Reads a member's waiting room events and confirms them, so the next read shows only new ones. */
async function drain(r: Awaited<ReturnType<typeof newRoom>>, who: Who, now = T0): Promise<[string, string][]> {
  const got = (await r.call("receive", who, undefined, now)).data;
  assert.equal((await r.raw(`receive?since=${got.cursor}`, who, undefined, now)).status, 200);
  return (got.messages as Json[]).filter((m) => m.event).map((m) => [m.event, m.text]);
}
const drainAll = async (r: Awaited<ReturnType<typeof newRoom>>, now = T0) => {
  for (const who of ["Asha", "Ravi", "Meera", "Dev"] as Who[]) await drain(r, who, now);
};

// ----- switched off: not there

test("tasks off: no task route, no set_roles, result_for unread, no roles or tasks in replies", async () => {
  for (const features of [NO_FEATURES, roomFeatures("managers,brief,recording,limits")]) {
    const r = await newRoom(features);
    assert.equal((await r.post("Asha", "Check the sheet")).status, 404);
    const set = await r.roles("Asha", { reviewer: ["Ravi"] });
    assert.equal(set.status, 400);
    assert.doesNotMatch(set.data.error, /set_roles/);
    const sent = await r.call("send", "Ravi", { text: "plain", result_for: 1, human: true });
    assert.equal(sent.status, 201, "result_for is simply not read");
    const got = (await r.call("receive", "Asha")).data;
    assert.equal(got.messages.at(-1).text, "plain");
    const st = await r.status("Ravi");
    assert.equal(st.room?.roles, undefined);
    assert.equal(st.room?.tasks, undefined);
    assert.doesNotMatch(st.summary, /task/i);
  }
});

test("tasks off: expire and nextWake never look at tasks", () => {
  const seen: string[] = [];
  const inner = sqlite();
  const sql: Sql = { exec: (q, ...b) => (seen.push(q), inner.exec(q, ...b)) };
  const room = new Room(sql, roomFeatures("managers,brief,recording,limits"));
  room.create("off", ["A", "B"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  seen.length = 0;
  room.expire(T0 + MIN);
  room.nextWake(T0 + MIN);
  assert.deepEqual(seen.filter((q) => /\btasks\b/.test(q)), []);
});

// ----- roles

test("set_roles: the owner or a manager, with the person's approval; at most 8; names like member names; known members", async () => {
  const r = await newRoom();
  const no = await r.call("manage", "Asha", { action: "set_roles", roles: { reviewer: ["Ravi"] } });
  assert.deepEqual([no.status, no.data.error], [400, NEEDS_PERSON]);
  assert.equal((await r.roles("Meera", { reviewer: ["Ravi"] })).status, 403);
  const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`role${i}`, ["Ravi"]]));
  assert.deepEqual([(await r.roles("Asha", nine)).status, (await r.roles("Asha", nine)).data.error], [400, "A room has at most 8 roles."]);
  for (const bad of ["", "a<b", "x".repeat(41), "Room"]) {
    const res = await r.roles("Asha", { [bad]: ["Ravi"] });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.match(res.data.error, /^Role names follow the rules for member names: /);
  }
  const unknown = await r.roles("Asha", { reviewer: ["Nobody"] });
  assert.deepEqual([unknown.status, unknown.data.error], [400, 'No member is called "Nobody"']);
  assert.equal((await r.roles("Asha", { reviewer: "Ravi" })).status, 400, "a list of names");
  await r.call("manage", "Asha", { action: "add_manager", label: "Ravi", human: true });
  const ok = await r.roles("Ravi", { reviewer: ["Meera", "meera", "Dev"], writer: ["Asha"] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.roles, { reviewer: ["Meera", "Dev"], writer: ["Asha"] }, "listed twice: kept once");
  assert.deepEqual((await r.status("Dev")).room.roles, { reviewer: ["Meera", "Dev"], writer: ["Asha"] });
  assert.deepEqual((await r.roles("Asha", {})).data.roles, {});
  assert.equal(kv(r.d, "roles"), null, "an empty object clears every role");
});

test("roles_set tells everyone but the setter, with the names; a claimer who loses the role opens the task", async () => {
  const r = await newRoom();
  await r.roles("Asha", { reviewer: ["Ravi", "Meera"], writer: ["Dev"] });
  assert.deepEqual(await drain(r, "Ravi"), [["roles_set", "Asha set the roles: reviewer: Ravi, Meera; writer: Dev."]]);
  assert.deepEqual(await drain(r, "Asha"), []);
  await r.post("Asha", "Review the sheet", { role: "reviewer" });
  await r.post("Asha", "Write it up", { role: "writer" });
  assert.equal((await r.claim("Ravi", 1)).status, 200);
  await drainAll(r);
  await r.roles("Asha", { reviewer: ["Meera"] }); // Ravi loses reviewer; writer is gone, with task #2 waiting for it
  assert.deepEqual(await drain(r, "Ravi"), [
    ["roles_set", "Asha set the roles: reviewer: Meera."],
    ["task_open", "Task #1 is open again: Ravi no longer holds the role."],
  ]);
  assert.deepEqual(taskRows(r.d).map((t) => [t.number, t.claimer]), [[1, null], [2, null]], "the writer's task stays, unclaimed");
  await drainAll(r);
  await r.roles("Asha", {});
  assert.deepEqual((await drain(r, "Meera")).at(0), ["roles_set", "Asha removed all roles."]);
});

test("role names that every JavaScript object already has are ordinary role names", async () => {
  const r = await newRoom();
  // built from JSON: in an object literal, "__proto__" would set the prototype instead of making a key
  const roles = JSON.parse('{"constructor": ["Ravi"], "__proto__": ["Meera"], "toString": []}');
  const set = await r.roles("Asha", roles);
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(JSON.stringify(set.data.roles), JSON.stringify(JSON.parse('{"constructor": ["Ravi"], "__proto__": ["Meera"], "toString": []}')), "all three stored and returned");
  const ok = async () => {
    for (const who of ["Asha", "Ravi", "Meera"] as Who[]) {
      assert.equal((await r.call("status", who)).status, 200, `status for ${who}`);
      assert.equal((await r.call("receive", who)).status, 200, `receive for ${who}`);
    }
  };
  await ok();
  assert.deepEqual((await r.post("Asha", "t", { role: "valueOf" })).data, { error: 'No role is called "valueOf".' });
  assert.deepEqual((await r.post("Asha", "t", { role: "hasOwnProperty" })).data, { error: 'No role is called "hasOwnProperty".' });
  assert.deepEqual((await r.post("Asha", "t", { role: "toString" })).data, { error: 'Nobody holds the role "toString".' });
  assert.equal((await r.post("Asha", "for constructor", { role: "constructor" })).status, 201);
  assert.equal((await r.post("Asha", "for __proto__", { role: "__proto__" })).status, 201);
  assert.equal((await r.claim("Meera", 1)).status, 403);
  assert.equal((await r.claim("Ravi", 1)).status, 200);
  assert.equal((await r.claim("Ravi", 2)).status, 403, "__proto__ is Meera's role, not his");
  await ok();
  await drainAll(r);
  const replaced = await r.roles("Asha", JSON.parse('{"__proto__": ["Meera"]}'));
  assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
  assert.deepEqual((await drain(r, "Ravi")).filter(([e]) => e === "task_open"), [["task_open", "Task #1 is open again: Ravi no longer holds the role."]]);
  assert.equal((await r.claim("Meera", 2)).status, 200, "__proto__ is Meera's role");
  await ok();
});

test("a task for a role only its poster holds is refused: nobody could take it", async () => {
  const r = await newRoom();
  await r.roles("Asha", { reviewer: ["Asha"], writer: ["Asha", "Ravi"] });
  assert.deepEqual((await r.post("Asha", "t", { role: "reviewer" })).data, { error: 'Nobody else holds the role "reviewer".' });
  assert.equal((await r.post("Asha", "t", { role: "reviewer" })).status, 400);
  assert.equal((await r.post("Asha", "t", { role: "writer" })).status, 201, "Ravi holds writer too");
  assert.equal((await r.post("Ravi", "t", { role: "reviewer" })).status, 201, "Asha can take Ravi's task");
});

// ----- posting

test("post: the text checks a message gets, the role, the claim time, and at most 50 tasks", async () => {
  const r = await newRoom();
  await r.roles("Asha", { reviewer: ["Ravi"], empty: [] });
  assert.deepEqual([(await r.post("Asha", "  ")).status, (await r.post("Asha", "  ")).data.error], [400, "Task text is required."]);
  assert.equal((await r.post("Asha", "x".repeat(8 * 1024 + 1))).status, 413);
  assert.deepEqual((await r.post("Asha", "t", { role: "nobody" })).data.error, 'No role is called "nobody".');
  assert.deepEqual((await r.post("Asha", "t", { role: "empty" })).data, { error: 'Nobody holds the role "empty".' });
  for (const bad of [14, 1441, 1.5, "60"]) assert.equal((await r.post("Asha", "t", { claim_minutes: bad })).status, 400, String(bad));
  const ok = await r.post("Asha", "Check rows 1 to 40", { role: "reviewer", claim_minutes: 15 });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.deepEqual(ok.data, { number: 1, expires: new Date(T0 + 7 * DAY).toISOString() });
  const asha = await r.member("Asha");
  for (let i = 2; i <= 50; i++) r.room.postTask(asha, `task ${i}`, null, null, true, T0);
  const full = await r.post("Asha", "one more");
  assert.deepEqual([full.status, full.data.error], [429, "This room has 50 tasks. Wait until some are done or cancelled."]);
  r.room.cancelTask(asha, 50, T0);
  assert.equal((await r.post("Asha", "fits now")).data.number, 51, "numbers are never reused");
});

test("task_posted tells everyone but the poster, with the role when there is one; the default claim is an hour", async () => {
  const r = await newRoom();
  await r.roles("Asha", { reviewer: ["Ravi"] });
  await drainAll(r);
  await r.post("Meera", "Check the totals");
  await r.post("Meera", "Check the names", { role: "reviewer" });
  assert.deepEqual(await drain(r, "Ravi"), [
    ["task_posted", "Task #1 from Meera: Check the totals"],
    ["task_posted", "Task #2 from Meera (for: reviewer): Check the names"],
  ]);
  assert.deepEqual(await drain(r, "Meera"), []);
  const claimed = await r.claim("Ravi", 1);
  assert.equal(claimed.data.until, new Date(T0 + 60 * MIN).toISOString());
});

// ----- claiming

test("claim: every refusal, with its status and words", async () => {
  const r = await newRoom();
  await r.roles("Asha", { reviewer: ["Ravi"] });
  await r.post("Asha", "for anyone");
  await r.post("Asha", "for a reviewer", { role: "reviewer" });
  await r.post("Asha", "another for anyone");
  const no = await r.task("Ravi", { action: "claim", number: 1 });
  assert.deepEqual([no.status, no.data.error], [400, NEEDS_PERSON]);
  assert.deepEqual([(await r.claim("Ravi", 9)).status, (await r.claim("Ravi", 9)).data.error], [404, "No task #9."]);
  assert.deepEqual((await r.claim("Asha", 1)).data, { error: "You can't take your own task." });
  assert.equal((await r.claim("Asha", 1)).status, 409);
  const role = await r.claim("Meera", 2);
  assert.deepEqual([role.status, role.data.error], [403, 'Task #2 is for the role "reviewer", which you don\'t hold.']);
  const won = await r.claim("Ravi", 1);
  assert.deepEqual(won.data, { number: 1, text: "for anyone", from: "Asha", until: new Date(T0 + 60 * MIN).toISOString() });
  const second = await r.claim("Ravi", 3);
  assert.deepEqual([second.status, second.data.error], [409, "You hold task #1. Finish or release it first."]);
});

test("two claims for one task: exactly one wins, whichever comes first, and the other is told who has it", async () => {
  for (const [first, then] of [["Ravi", "Meera"], ["Meera", "Ravi"]] as const) {
    const r = await newRoom();
    await r.post("Asha", "one task");
    const [a, b] = [await r.claim(first, 1), await r.claim(then, 1)];
    assert.equal(a.status, 200);
    assert.deepEqual([b.status, b.data.error], [409, `Already taken by ${first}.`]);
    assert.deepEqual(taskRows(r.d)[0].claimer, (await r.member(first)).idx);
  }
});

test("the claim is decided by one conditional write: a task taken between the check and the write is refused", () => {
  // what a second claim sees if the row changed after it was read: the write's own result decides
  const room = new Room(sqlite(), TASKS);
  room.create("cas", ["Asha", "Ravi", "Meera"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  const [asha, ravi, meera] = [room.member("h0")!, room.member("h1")!, room.member("h2")!];
  room.postTask(asha, "one", null, null, true, T0);
  // Meera's claim reads the task as open, then Ravi's write lands first
  const sql = (room as unknown as { sql: Sql }).sql;
  const exec = sql.exec.bind(sql);
  let once = true;
  sql.exec = (q, ...b) => {
    if (once && /^UPDATE tasks SET claimer/.test(q)) {
      once = false;
      exec("UPDATE tasks SET claimer = ?, claimed_at = ? WHERE number = 1", ravi.idx, T0);
    }
    return exec(q, ...b);
  };
  assert.throws(() => room.claimTask(meera, 1, true, T0), (e: RoomError) => e.status === 409 && e.message === "Already taken by Ravi.");
});

// ----- release, cancel, take back

test("release, cancel and take back: who may, and each one's words", async () => {
  const r = await newRoom();
  await r.call("manage", "Asha", { action: "add_manager", label: "Dev", human: true });
  await r.post("Meera", "one");
  await r.post("Meera", "two");
  await r.claim("Ravi", 1);
  await drainAll(r);
  assert.deepEqual([(await r.task("Meera", { action: "release", number: 1 })).status, (await r.task("Meera", { action: "release", number: 1 })).data.error], [403, "You don't hold task #1."]);
  const tb = await r.task("Meera", { action: "take_back", number: 1 });
  assert.deepEqual([tb.status, tb.data.error], [400, NEEDS_PERSON]);
  assert.equal((await r.task("Ravi", { action: "take_back", number: 1, human: true })).status, 403, "the claimer is not the poster, the owner or a manager");
  assert.deepEqual((await r.task("Meera", { action: "take_back", number: 2, human: true })).data, { error: "Task #2 isn't taken." });
  assert.equal((await r.task("Meera", { action: "take_back", number: 1, human: true })).status, 200);
  assert.deepEqual(await drain(r, "Ravi"), [["task_open", "Task #1 is open again: Meera took it back."]]);
  await r.claim("Ravi", 1);
  assert.equal((await r.task("Ravi", { action: "release", number: 1 })).status, 200);
  assert.deepEqual((await drain(r, "Asha")).at(-1), ["task_open", "Task #1 is open again: Ravi released it."]);
  const cancel = await r.task("Ravi", { action: "cancel", number: 2 });
  assert.deepEqual([cancel.status, cancel.data.error], [403, "Only the task's poster, the owner or a manager can cancel it."]);
  assert.equal((await r.task("Dev", { action: "cancel", number: 2 })).status, 200, "a manager may");
  assert.deepEqual((await drain(r, "Meera")).at(-1), ["task_gone", "Task #2 was cancelled by Dev."]);
  assert.equal((await r.task("Dev", { action: "cancel", number: 2 })).status, 404);
  const bad = await r.task("Ravi", { action: "finish", number: 1 });
  assert.deepEqual([bad.status, bad.data.error], [400, "The action must be post, claim, release, cancel or take_back."]);
});

// ----- timers

test("a claim runs out and the task opens; a task unclaimed for 7 days goes; one released after its 7 days goes at the next check", async () => {
  // straight to the room, so no other call's check runs in between
  const r = await newRoom();
  const [asha, ravi, meera] = [await r.member("Asha"), await r.member("Ravi"), await r.member("Meera")];
  r.room.postTask(asha, "quick", null, 15, true, T0);
  r.room.postTask(asha, "never taken", null, null, true, T0);
  r.room.postTask(asha, "late", null, null, true, T0);
  r.room.claimTask(ravi, 1, true, T0);
  await drainAll(r);
  assert.ok(r.room.nextWake(T0).nextAt! <= T0 + 15 * MIN, "the alarm comes for the claim's end");
  r.room.expire(T0 + 15 * MIN - 1);
  assert.equal(taskRows(r.d)[0].claimer, ravi.idx, "not yet");
  r.room.expire(T0 + 15 * MIN);
  assert.equal(taskRows(r.d)[0].claimer, null);
  r.room.claimTask(meera, 3, true, T0 + 7 * DAY - MIN);
  r.room.expire(T0 + 7 * DAY);
  assert.deepEqual(taskRows(r.d).map((t) => t.number), [3], "#1 and #2 expired unclaimed; #3 is held");
  const events = (await drain(r, "Asha", T0 + 7 * DAY)).filter(([e]) => e !== "task_claimed");
  assert.deepEqual(events, [
    ["task_open", "Task #1 is open again: Ravi's time ran out."],
    ["task_gone", "Task #1 expired unclaimed."],
    ["task_gone", "Task #2 expired unclaimed."],
  ]);
  r.room.releaseTask(meera, 3, T0 + 7 * DAY + MIN);
  assert.deepEqual(taskRows(r.d).map((t) => t.number), [3], "released: open again, for now");
  await r.status("Asha", T0 + 7 * DAY + 2 * MIN); // the next call's check
  assert.deepEqual(taskRows(r.d), []);
});

test("nextWake includes the earliest task time; with nothing due, the task check costs one statement", () => {
  const counted = (features: RoomFeatures) => {
    let n = 0;
    const d = new DatabaseSync(":memory:");
    const inner = sqlite(d);
    const room = new Room({ exec: (q, ...b) => (n++, inner.exec(q, ...b)) }, features);
    room.create("w", ["A", "B", "C"].map((label, i) => ({ label, keyHash: `h${i}` })), 7 * DAY, T0);
    return { d, room, count: (f: () => unknown) => ((n = 0), f(), n) };
  };
  const on = counted(ALL_FEATURES);
  const [a, b] = [on.room.member("h0")!, on.room.member("h1")!];
  on.room.postTask(a, "x", null, 30, true, T0);
  on.room.claimTask(b, 1, true, T0 + MIN);
  on.d.exec("DELETE FROM kv WHERE k = 'stats_since'"); // so nothing else is due before the claim's end
  assert.equal(on.room.nextWake(T0 + 2 * MIN).nextAt, T0 + 31 * MIN, "the claim's end");
  const off = counted(roomFeatures("managers,brief,recording,limits"));
  assert.equal(on.count(() => on.room.expire(T0 + 2 * MIN)), off.count(() => off.room.expire(T0 + 2 * MIN)) + 1, "both kinds of timer in one statement");
  assert.equal(on.count(() => on.room.nextWake(T0 + 2 * MIN)), off.count(() => off.room.nextWake(T0 + 2 * MIN)) + 1);
});

// ----- the result

test("result_for: the claimer's result goes to everyone, prefixed, and the task is gone", async () => {
  const r = await newRoom();
  await r.post("Asha", "Count the rows");
  await r.claim("Ravi", 1);
  await drainAll(r);
  const sent = await r.call("send", "Ravi", { text: "412 rows.", result_for: 1, human: true });
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  assert.deepEqual(taskRows(r.d), []);
  const got = (await r.call("receive", "Asha")).data.messages as Json[];
  assert.deepEqual(got.map((m) => [m.from, m.text, m.event ?? null]), [["Ravi", "Result for task #1:\n\n412 rows.", null]], "the message is the news: no event");
});

test("result_for: a send refused for any reason leaves the task as it was, and sends nothing", async () => {
  const r = await newRoom(roomFeatures("managers,tasks,limits"));
  await r.post("Asha", "Count the rows");
  await r.claim("Ravi", 1);
  const held = () => taskRows(r.d)[0];
  const before = held();
  // the prefix counts toward the size: text that would fit alone doesn't with it
  const tooLong = await r.call("send", "Ravi", { text: "x".repeat(8 * 1024 - 5), result_for: 1, human: true });
  assert.equal(tooLong.status, 413);
  const to = await r.call("send", "Ravi", { text: "done", result_for: 1, to: ["Asha"], human: true });
  assert.deepEqual([to.status, to.data.error], [400, "A task's result goes to everyone: leave out to."]);
  const notMine = await r.call("send", "Meera", { text: "done", result_for: 1, human: true });
  assert.deepEqual([notMine.status, notMine.data.error], [409, "You don't hold task #1. Claim it again before you send its result."]);
  // Ravi at his unapproved limit (10 in the hour): refused last, and the task stays his
  for (let i = 0; i < 10; i++) assert.equal((await r.call("send", "Ravi", { text: `note ${i}` })).status, 201);
  assert.equal((await r.call("send", "Ravi", { text: "done", result_for: 1 })).status, 409);
  assert.deepEqual(held(), before);
  // a claim that ran out a millisecond ago (no check ran in between) isn't held
  const ravi = await r.member("Ravi");
  assert.throws(() => r.room.send(ravi, "done", undefined, T0 + 60 * MIN, true, null, 1), (e: RoomError) => e.status === 409);
  assert.deepEqual(held(), before);
  const asha = (await r.call("receive", "Asha")).data.messages as Json[];
  assert.ok(!asha.some((m) => /^Result for task/.test(m.text)), "nothing was sent");
});

// ----- removing and leaving

test("removed or leaving: the claimed task opens, posted tasks go, the roles lose them, and they are told nothing", async () => {
  const r = await newRoom();
  await r.roles("Asha", { reviewer: ["Ravi", "Meera"] });
  await r.post("Asha", "Asha's task");
  await r.post("Meera", "Meera's task");
  await r.claim("Ravi", 1);
  await drainAll(r);
  assert.equal((await r.call("manage", "Asha", { action: "remove_member", label: "Ravi" })).status, 200);
  assert.deepEqual((await drain(r, "Meera")).filter(([e]) => e.startsWith("task")), [["task_open", "Task #1 is open again: Ravi was removed."]]);
  for (const who of ["Asha", "Dev"] as Who[]) await drain(r, who); // Ravi is gone: his link opens nothing
  assert.deepEqual((await r.status("Meera")).room.roles, { reviewer: ["Meera"] });
  assert.deepEqual(taskRows(r.d).map((t) => [t.number, t.claimer]), [[1, null], [2, null]]);
  assert.equal((await r.call("member", "Meera", { action: "leave" })).status, 200);
  assert.deepEqual((await drain(r, "Dev")).filter(([e]) => e.startsWith("task")), [["task_gone", "Task #2 ended: Meera left."]]);
  assert.deepEqual(taskRows(r.d).map((t) => t.number), [1]);
  assert.deepEqual((await r.status("Asha")).room.roles, { reviewer: [] });
  assert.equal(r.d.prepare("SELECT COUNT(*) AS n FROM pending p JOIN messages m ON m.seq = p.seq WHERE m.event LIKE 'task%' AND p.member IN (1, 2)").get()!.n, 0, "nothing waits for the members who are gone");
});

// ----- limits

test("limits: a post counts as an unapproved message, a refused post leaves the count alone, a claim resets it", async () => {
  const r = await newRoom(roomFeatures("managers,tasks,limits"));
  const ravi = await r.member("Ravi");
  const count = () => JSON.parse(String(kv(r.d, `auto:${ravi.idx}`) ?? "[]")).length;
  assert.equal((await r.post("Ravi", "one")).status, 201);
  assert.equal(count(), 1);
  assert.equal((await r.post("Ravi", "bad", { role: "nobody" })).status, 400);
  assert.equal(count(), 1, "refused before it counted");
  for (let i = 0; i < 9; i++) await r.post("Ravi", `t${i}`);
  const eleventh = await r.post("Ravi", "too many");
  assert.equal(eleventh.status, 409);
  assert.match(eleventh.data.error, /^You sent 10 messages in the last hour/);
  assert.equal(taskRows(r.d).length, 10, "the refused post stored nothing");
  await r.post("Asha", "for Ravi", { human: true });
  assert.equal((await r.claim("Ravi", 11)).status, 200);
  assert.equal(count(), 0, "his person approved the claim");
});

// ----- recording

test("recording: a post is recorded only if its poster agreed, and no line names a member who hasn't", () => {
  const d = new DatabaseSync(":memory:");
  const room = new Room(sqlite(d), roomFeatures("managers,tasks,recording"));
  room.create("rec", ["Asha", "Ravi", "Meera"].map((label, i) => ({ label, keyHash: `h${i}` })), 7 * DAY, T0);
  const [asha, ravi, meera] = [room.member("h0")!, room.member("h1")!, room.member("h2")!];
  const { gen } = room.startRecording(asha, true, T0);
  room.startDone(gen, asha, { content_hash: "h", bytes: 100 }, T0);
  room.agreeRecording(asha, true, T0); // Asha agreed; Ravi and Meera didn't
  room.setRoles(asha, { reviewer: ["Ravi", "Meera"] }, true, T0);
  room.postTask(asha, "Check the [link](https://evil.example)", "reviewer", null, true, T0); // #1: recorded, as a message
  room.postTask(ravi, "Ravi's secret task", null, null, true, T0); // #2: not recorded
  room.claimTask(ravi, 1, true, T0);
  room.releaseTask(ravi, 1, T0);
  room.claimTask(meera, 1, true, T0);
  room.takeBackTask(asha, 1, true, T0);
  room.claimTask(ravi, 1, true, T0);
  room.expire(T0 + 61 * MIN); // Ravi's time ran out
  room.claimTask(meera, 2, true, T0 + 62 * MIN);
  room.send(meera, "done", undefined, T0 + 63 * MIN, true, null, 2);
  room.cancelTask(asha, 1, T0 + 64 * MIN);
  room.postTask(ravi, "another", null, null, true, T0 + 65 * MIN);
  room.leave(ravi, T0 + 66 * MIN);
  const lines = (d.prepare("SELECT body FROM outbox ORDER BY n").all() as { body: string }[]).map((o) => o.body).join("\n");
  assert.doesNotMatch(lines, /Ravi|Meera/, lines);
  assert.doesNotMatch(lines, /secret task/, "a post by a member who didn't agree: its text isn't recorded");
  assert.match(lines, /Asha set the roles\./);
  assert.match(lines, /```text\nTask #1 \(for: reviewer\): Check the \[link\]\(https:\/\/evil\.example\)\n```/, "a task's text is in a code block");
  assert.match(lines, /A member posted task #2\./);
  for (const line of ["A member took task #1.", "Task #1 is open again: a member released it.", "Task #1 is open again: Asha took it back.", "Task #1 is open again: a member's time ran out.", "Task #1 was cancelled by Asha.", "Task #3 ended: a member left."]) {
    assert.ok(lines.includes(line), `${line}\n---\n${lines}`);
  }
});

// ----- events

test("each event goes to everyone but the caller, is pushed at once, and never counts as a message", async () => {
  const r = await newRoom();
  await r.post("Asha", "one");
  assert.equal(r.pushed.length, 1, "pushed in the call that made it");
  await r.claim("Ravi", 1);
  assert.equal(r.pushed.length, 2);
  const to = (seq: number) => (r.d.prepare("SELECT member FROM pending WHERE seq = ? ORDER BY member").all(seq) as Json[]).map((p) => p.member);
  const [asha, ravi] = [await r.member("Asha"), await r.member("Ravi")];
  assert.ok(!to(r.pushed[0]).includes(asha.idx));
  assert.ok(!to(r.pushed[1]).includes(ravi.idx));
  assert.equal(r.room.summary(T0, null).messages_sent, 0);
});

// ----- replies

test("replies: roles, and tasks as counts on receive and as a list on status; the summary's sentences", async () => {
  const r = await newRoom();
  await r.roles("Asha", { reviewer: ["Ravi"] });
  await r.post("Asha", "for anyone");
  await r.post("Asha", "for a reviewer", { role: "reviewer" });
  await r.post("Ravi", "Ravi's own");
  const meera = (await r.call("receive", "Meera")).data;
  // open: every task nobody holds; for_you: the ones this member may take
  assert.deepEqual(meera.room.tasks, { open: 3, for_you: 2, yours: null }, "#1 and #3: Meera doesn't hold reviewer");
  assert.match(meera.summary, / Open tasks you can take: 2 \(room_status lists them\)\./);
  // seen with real agents: a poster who can take none read "open: 0" as "no task is open"
  const dev = (await r.call("receive", "Dev")).data;
  assert.deepEqual(dev.room.tasks, { open: 3, for_you: 2, yours: null });
  const r2 = await newRoom();
  await r2.roles("Asha", { reviewer: ["Ravi"] });
  await r2.post("Asha", "for a reviewer", { role: "reviewer" });
  const poster = (await r2.call("receive", "Asha")).data;
  assert.deepEqual(poster.room.tasks, { open: 1, for_you: 0, yours: null });
  assert.match(poster.summary, / Open tasks: 1, none that you can take \(room_status lists them\)\./);
  // the answer to set_roles says who was told, and that the list replaced the earlier one
  const set = await r2.roles("Asha", { reviewer: ["Ravi"], tester: ["Meera"] });
  assert.equal(
    (formatManage(set.data) as { note: string }).note,
    "These are the room's roles now: they replace any earlier ones. The other members are told."
  );
  await r.claim("Ravi", 2, T0 + MIN);
  const ravi = (await r.call("receive", "Ravi", undefined, T0 + 2 * MIN)).data;
  assert.deepEqual(ravi.room.tasks, { open: 2, for_you: 1, yours: 2 }, "#1 and his own #3 are open; he may take #1");
  assert.match(ravi.summary, / You hold task #2 until 10:01 UTC: send its result with result_for, or release it\./);
  const st = await r.status("Dev", T0 + 2 * MIN);
  assert.deepEqual(st.room.roles, { reviewer: ["Ravi"] });
  assert.deepEqual(st.room.tasks, [
    { number: 1, from: "Asha", role: null, claimed_by: null, text: "for anyone" },
    { number: 2, from: "Asha", role: "reviewer", claimed_by: "Ravi", text: "for a reviewer", until: new Date(T0 + 61 * MIN).toISOString() },
    { number: 3, from: "Ravi", role: null, claimed_by: null, text: "Ravi's own" },
  ]);
  const closed = await r.call("manage", "Asha", { action: "close_room" });
  assert.equal(closed.data.open_tasks, 3);
});

// ----- what it costs

test("statements with every switch on and 8 members, 3 tasks (one claimed)", () => {
  let n = 0;
  const inner = sqlite();
  const room = new Room({ exec: (q, ...b) => (n++, inner.exec(q, ...b)) }, ALL_FEATURES);
  room.create("cost", ["A", "B", "C", "D", "E", "F", "G", "H"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  const [a, b] = [room.member("h0")!, room.member("h1")!];
  room.setRoles(a, { reviewer: ["B", "C"] }, true, T0);
  for (const t of ["one", "two", "three"]) room.postTask(a, t, null, null, true, T0);
  room.claimTask(b, 1, true, T0);
  room.send(a, "first", undefined, T0 + 1, true);
  const cost = (f: () => unknown) => ((n = 0), f(), n);
  const counts = {
    send: cost(() => room.send(a, "hello", undefined, T0 + 2, true)),
    receive: cost(() => room.receive(b, 0, T0 + 3)),
    status: cost(() => room.status(b, T0 + 4)),
    expire: cost(() => room.expire(T0 + 5)),
  };
  assert.ok(counts.send <= 45 && counts.receive <= 20 && counts.status <= 15 && counts.expire <= 10, JSON.stringify(counts));
});

// ----- found by the independent review of the whole branch

// A task post is an event to every member's agent. With `limits` off, the room-wide rule that stops two
// agents answering each other with no person in the loop must count posts too, or it can be walked round.
test("limits off: task posts count toward the 20 in a row with no person approving, as messages do", async () => {
  const r = await newRoom();
  await r.call("status", "Ravi");
  for (let i = 0; i < 12; i++) assert.equal((await r.post("Asha", `task ${i}`)).status, 201);
  for (let i = 0; i < 8; i++) assert.equal((await r.call("send", "Ravi", { text: `m${i}` })).status, 201);
  const refused = await r.post("Asha", "one more");
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /20 messages in a row were sent by agents with no person approving one/);
  assert.equal(taskRows(r.d).length, 12, "a refused post made no task");
  assert.equal((await r.call("send", "Ravi", { text: "still refused" })).status, 409);
  assert.equal((await r.post("Asha", "approved by Asha's person", { human: true })).status, 201);
  assert.equal((await r.post("Asha", "counts from zero again")).status, 201);
});

// room_status lists every task. 50 tasks of 8 KB would make each member's status reply 400 KB.
test("status lists a long task's first 2000 characters and says it was cut; the claim reply has it all", async () => {
  const r = await newRoom();
  const long = "x".repeat(5000);
  await r.post("Asha", long, { human: true });
  await r.post("Asha", "short", { human: true });
  const tasks = (await r.status("Ravi")).room.tasks as Json[];
  assert.deepEqual(tasks.map((t) => [t.text.length, t.text_cut ?? false]), [[2000, true], [5, false]]);
  assert.equal((await r.claim("Ravi", 1)).data.text, long);
});

test("the room's own names are refused for members with any switch that makes the room speak, and allowed with none", async () => {
  for (const [features, refused] of [["brief", true], ["tasks", true], ["recording", true], ["managers", true], ["limits", false], ["", false]] as const) {
    assert.equal("error" in parseCreate({ members: ["Asha", "Room"] }, roomFeatures(features)), refused, `create with [${features}]`);
  }
  const r = await newRoom(roomFeatures("tasks"));
  const added = await r.call("manage", "Asha", { action: "add_member", label: "mdshare", key: "mbr_" + "c".repeat(24) });
  assert.equal(added.status, 400);
  assert.match(added.data.error, /the room itself speaks under that name/);
});
