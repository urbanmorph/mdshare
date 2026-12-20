// Piece 6 (rooms spec, "Local logs: clean-up on start"): a saved room's link and log are deleted 90
// days after the room ended. The package learns that a room ended from its own calls; it never checks
// every saved room every day (a status call marks the member as present, and counts as a call). Only a
// room unused here for 30 days gets one status call, at most once a day. Each test counts the calls.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, access, utimes, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupRooms, cleanupSoon, handleTool, markRoomEnded } from "../src/core.js";
import { run } from "../src/cli.js";

const DAY = 86400_000;
const NOW = Date.UTC(2027, 5, 1, 12, 0, 0);
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const key = (c) => `mbr_${c.repeat(32)}`;
const link = (id, c) => `https://agents.mdshare.live/r/${id}?key=${key(c)}`;

let home, store, calls, answer;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mdshare-ended-"));
  process.env.HOME = home;
  delete process.env.MDSHARE_URL;
  delete process.env.MDSHARE_ROOM_LOG;
  store = join(home, ".mdshare-mcp");
  calls = [];
  // each room id answers: "open" (200), "gone" (404) or "down" (no answer)
  answer = {};
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    calls.push(u.pathname);
    const id = u.pathname.split("/")[3];
    const a = answer[id] ?? "open";
    if (a === "down") throw new TypeError("fetch failed");
    if (a === "gone") return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    return new Response(JSON.stringify({ members: [{ label: "Me", you: true }], messages: [], cursor: 0, expired: [] }), { status: 200 });
  };
});

/** Saves room records, and a log for each (dated `logDaysAgo`, or none when null). */
async function save(records, { logDaysAgo = {} } = {}) {
  await mkdir(join(store, "rooms"), { recursive: true });
  await writeFile(join(store, "rooms.json"), JSON.stringify(records));
  for (const [id, days] of Object.entries(logDaysAgo)) {
    const log = join(store, "rooms", `${id}.jsonl`);
    await writeFile(log, '{"text":"hi"}\n');
    const t = new Date(NOW - days * DAY);
    await utimes(log, t, t);
  }
}
const saved = async () => JSON.parse(await readFile(join(store, "rooms.json"), "utf-8"));
const exists = (p) => access(p).then(() => true, () => false);
const logOf = (id) => join(store, "rooms", `${id}.jsonl`);
const statusCalls = () => calls.filter((p) => p.endsWith("/status")).length;

// ----- marking a room ended during normal use -----

test("a room call that answers not found marks that member's saved room ended", async () => {
  await save([{ id: "GoneRoom01", label: "Me", url: link("GoneRoom01", "a"), joined_at: ago(3) }, { id: "OpenRoom01", label: "Me", url: link("OpenRoom01", "b"), joined_at: ago(3) }]);
  answer.GoneRoom01 = "gone";
  await assert.rejects(handleTool("receive_messages", { room: "GoneRoom01" }));
  const [gone, open] = await saved();
  assert.ok(!Number.isNaN(Date.parse(gone.ended_at)), "ended_at is a date");
  assert.equal(open.ended_at, undefined);
});

test("send, status and manage mark it too; a refused file (404 on file) and a network error do not", async () => {
  await save([{ id: "GoneRoom01", label: "Me", url: link("GoneRoom01", "a"), joined_at: ago(3) }]);
  answer.GoneRoom01 = "gone";
  // a file that isn't waiting answers 404 while the room is alive
  await assert.rejects(handleTool("save_attachment", { room: "GoneRoom01", file_id: "f1" }));
  assert.equal((await saved())[0].ended_at, undefined, "not found for a file is not the room ending");
  answer.GoneRoom01 = "down";
  for (const tool of ["receive_messages", "room_status"]) await assert.rejects(handleTool(tool, { room: "GoneRoom01" }));
  assert.equal((await saved())[0].ended_at, undefined, "no answer is not an ending");
  answer.GoneRoom01 = "gone";
  for (const [tool, args] of [["send_message", { text: "hi" }], ["room_status", {}], ["manage_room", { action: "add", member: "X" }]]) {
    await save([{ id: "GoneRoom01", label: "Me", url: link("GoneRoom01", "a"), joined_at: ago(3) }]);
    await assert.rejects(handleTool(tool, { room: "GoneRoom01", ...args }));
    assert.ok((await saved())[0].ended_at, tool);
  }
});

test("an existing ended_at is never moved", async () => {
  await save([{ id: "GoneRoom01", label: "Me", url: link("GoneRoom01", "a"), joined_at: ago(100), ended_at: ago(40) }]);
  answer.GoneRoom01 = "gone";
  await assert.rejects(handleTool("room_status", { room: "GoneRoom01" }));
  assert.equal((await saved())[0].ended_at, ago(40));
  await markRoomEnded({ id: "GoneRoom01", url: link("GoneRoom01", "a") }, NOW);
  assert.equal((await saved())[0].ended_at, ago(40));
});

test("listen: the live connection ending because the room is gone marks it ended; being replaced does not", async () => {
  await save([{ id: "GoneRoom01", label: "Me", url: link("GoneRoom01", "a"), joined_at: ago(1) }]);
  let connected;
  const io = { out() {}, err() {}, connectRoom: (o) => (connected(o), { ack() {}, stop() {} }) };
  /** Runs listen and resolves with the room's callbacks once it connects. */
  const listen = () => {
    const room = new Promise((r) => (connected = r));
    return [run(["listen", "GoneRoom01"], io), room];
  };
  let [done, room] = listen();
  (await room).onEnd("Replaced by a newer connection", false);
  await done;
  assert.equal((await saved())[0].ended_at, undefined);
  [done, room] = listen();
  (await room).onEnd("Not found", true);
  await done;
  assert.ok((await saved())[0].ended_at);
});

// ----- the daily clean-up -----

test("no saved rooms: no call, and nothing is written", async () => {
  await cleanupRooms(NOW);
  assert.equal(calls.length, 0);
  assert.equal(await exists(store), false, "a user who never used rooms gets no folder");
});

test("ended 89 days ago is kept; 90 days ago its link, log and brief go, but saved files stay", async () => {
  await save([
    { id: "Kept000001", label: "Me", url: link("Kept000001", "a"), joined_at: ago(200), ended_at: ago(89) },
    { id: "Gone000001", label: "Me", url: link("Gone000001", "b"), joined_at: ago(200), ended_at: ago(90) },
  ], { logDaysAgo: { Kept000001: 95, Gone000001: 95 } });
  await writeFile(join(store, "rooms", "Gone000001.brief.md"), "# Brief");
  await mkdir(join(store, "rooms", "Gone000001", "files"), { recursive: true });
  await writeFile(join(store, "rooms", "Gone000001", "files", "chart.png"), "png");
  await cleanupRooms(NOW);
  assert.equal(calls.length, 0, "ended rooms are never asked about");
  assert.deepEqual((await saved()).map((r) => r.id), ["Kept000001"]);
  assert.ok(await exists(logOf("Kept000001")));
  assert.equal(await exists(logOf("Gone000001")), false);
  assert.equal(await exists(join(store, "rooms", "Gone000001.brief.md")), false);
  assert.ok(await exists(join(store, "rooms", "Gone000001", "files", "chart.png")), "the user's saved files are theirs");
});

test("a room used yesterday is not asked about, even when it was joined long ago", async () => {
  await save([{ id: "Busy000001", label: "Me", url: link("Busy000001", "a"), joined_at: ago(120) }], { logDaysAgo: { Busy000001: 1 } });
  await cleanupRooms(NOW);
  assert.equal(calls.length, 0);
  assert.equal((await saved())[0].ended_at, undefined);
});

test("unused for 31 days: one status call each; alive is kept unmarked, gone is marked ended now", async () => {
  await save([
    { id: "Alive00001", label: "Me", url: link("Alive00001", "a"), joined_at: ago(60) },
    { id: "Gone000001", label: "Me", url: link("Gone000001", "b"), joined_at: ago(60) },
  ], { logDaysAgo: { Alive00001: 31, Gone000001: 31 } });
  answer.Gone000001 = "gone";
  await cleanupRooms(NOW);
  assert.deepEqual(calls.sort(), ["/api/rooms/Alive00001/status", "/api/rooms/Gone000001/status"]);
  const [alive, gone] = await saved();
  assert.equal(alive.ended_at, undefined);
  assert.equal(gone.ended_at, new Date(NOW).toISOString());
  assert.ok(await exists(logOf("Gone000001")), "kept for 90 more days");
});

test("a room kept alive only by our own check is asked once, then again 30 days later: 2 calls in 31 days, not 31", async () => {
  // a status call counts this member as seen, which keeps the room alive on the server; asking every
  // day would keep a room nobody uses alive for ever (and show the member present every day)
  await save([{ id: "Alive00001", label: "Me", url: link("Alive00001", "a"), joined_at: ago(60) }], { logDaysAgo: { Alive00001: 31 } });
  for (let day = 0; day <= 30; day++) await cleanupRooms(NOW + day * DAY);
  assert.equal(statusCalls(), 2);
  const [r] = await saved();
  assert.equal(r.checked_at, new Date(NOW + 30 * DAY).toISOString());
  assert.equal(r.ended_at, undefined);
  await cleanupRooms(NOW + 31 * DAY);
  assert.equal(statusCalls(), 2, "not the day after the second check either");
});

test("the server can't be reached: nothing is marked", async () => {
  await save([{ id: "Down000001", label: "Me", url: link("Down000001", "a"), joined_at: ago(45) }]);
  answer.Down000001 = "down";
  await cleanupRooms(NOW);
  assert.equal(statusCalls(), 1);
  assert.equal((await saved())[0].ended_at, undefined);
  assert.equal((await saved())[0].checked_at, undefined, "no answer: not counted as asked");
  await cleanupRooms(NOW + DAY);
  assert.equal(statusCalls(), 2, "so it asks again the next day");
});

test("a second run within 24 hours does nothing; a day later it runs again", async () => {
  // a room the server didn't answer for: asked again on the next run, so each run shows as a call
  await save([{ id: "Down000001", label: "Me", url: link("Down000001", "a"), joined_at: ago(45) }]);
  answer.Down000001 = "down";
  await cleanupRooms(NOW);
  assert.equal(calls.length, 1);
  await cleanupRooms(NOW + DAY - 1);
  assert.equal(calls.length, 1, "no call within 24 hours");
  await cleanupRooms(NOW + DAY);
  assert.equal(calls.length, 2);
});

test("a damaged or missing last-run file counts as never run", async () => {
  await save([{ id: "Alive00001", label: "Me", url: link("Alive00001", "a"), joined_at: ago(45) }]);
  await writeFile(join(store, "rooms-cleanup.json"), "{not json");
  await cleanupRooms(NOW);
  assert.equal(calls.length, 1);
});

test("two members of one room here: each record goes on its own; the log goes with the last one", async () => {
  const me = { id: "Shared0001", label: "Me", url: link("Shared0001", "a"), joined_at: ago(200), ended_at: ago(95) };
  const other = { id: "Shared0001", label: "Bot", url: link("Shared0001", "b"), joined_at: ago(200), joined: false };
  await save([me, other], { logDaysAgo: { Shared0001: 2 } });
  await cleanupRooms(NOW);
  assert.deepEqual((await saved()).map((r) => r.label), ["Bot"]);
  assert.ok(await exists(logOf("Shared0001")), "another member here still uses the room");
  assert.equal(calls.length, 0, "used two days ago: not asked about");
  await save([{ ...other, ended_at: ago(91) }]);
  await cleanupRooms(NOW + 2 * DAY);
  assert.deepEqual(await saved(), []);
  assert.equal(await exists(logOf("Shared0001")), false);
});

test("with logs off, the day it was joined is its last use", async () => {
  process.env.MDSHARE_ROOM_LOG = "0";
  await save([
    { id: "Old0000001", label: "Me", url: link("Old0000001", "a"), joined_at: ago(31) },
    { id: "New0000001", label: "Me", url: link("New0000001", "b"), joined_at: ago(5) },
  ]);
  await cleanupRooms(NOW);
  assert.deepEqual(calls, ["/api/rooms/Old0000001/status"]);
});

test("an unreadable ended_at counts as not ended: kept, and set properly if the room is gone", async () => {
  await save([{ id: "Odd0000001", label: "Me", url: link("Odd0000001", "a"), joined_at: ago(200), ended_at: "someday" }]);
  answer.Odd0000001 = "gone";
  await cleanupRooms(NOW);
  const [r] = await saved();
  assert.equal(r.ended_at, new Date(NOW).toISOString());
  assert.equal(calls.length, 1);
});

test("a closed room's log, with no saved record left, goes 90 days after it last changed; its saved files stay", async () => {
  // close forgets the room's records at once; its log stayed behind
  await save([], { logDaysAgo: { Closed0089: 89, Closed0090: 90 } });
  await writeFile(join(store, "rooms", "Closed0090.brief.md"), "# Brief");
  await utimes(join(store, "rooms", "Closed0090.brief.md"), new Date(NOW - 90 * DAY), new Date(NOW - 90 * DAY));
  await mkdir(join(store, "rooms", "Closed0090", "files"), { recursive: true });
  await writeFile(join(store, "rooms", "Closed0090", "files", "a.csv"), "x");
  await cleanupRooms(NOW);
  assert.equal(calls.length, 0);
  assert.ok(await exists(logOf("Closed0089")));
  assert.equal(await exists(logOf("Closed0090")), false);
  assert.equal(await exists(join(store, "rooms", "Closed0090.brief.md")), false);
  assert.ok(await exists(join(store, "rooms", "Closed0090", "files", "a.csv")));
});

test("a log whose room still has a saved record is never deleted for its age; other files in rooms/ are left alone", async () => {
  await save([{ id: "Quiet00001", label: "Me", url: link("Quiet00001", "a"), joined_at: ago(300), ended_at: ago(10) }], { logDaysAgo: { Quiet00001: 200 } });
  const others = ["notes.txt", "Quiet00001.jsonl.bak", "x.jsonl", "Old0000001.md", ".DS_Store"];
  for (const name of others) {
    await writeFile(join(store, "rooms", name), "x");
    await utimes(join(store, "rooms", name), new Date(NOW - 400 * DAY), new Date(NOW - 400 * DAY));
  }
  await cleanupRooms(NOW);
  assert.ok(await exists(logOf("Quiet00001")), "its record decides, 90 days after the room ended");
  assert.deepEqual((await readdir(join(store, "rooms"))).sort(), [...others, "Quiet00001.jsonl"].sort());
});

test("cleanupSoon never waits and never fails, and says nothing that holds a key", async () => {
  await save([{ id: "Down000001", label: "Me", url: link("Down000001", "a"), joined_at: ago(45) }]);
  let asked;
  const lookedUp = new Promise((r) => (asked = r));
  globalThis.fetch = async () => { asked(); throw new Error(`boom ${key("a")}`); };
  const said = [];
  const { error, warn, log } = console;
  console.error = console.warn = console.log = (...a) => said.push(a.join(" "));
  try {
    assert.equal(cleanupSoon(NOW), undefined, "returns at once, nothing to await");
    await lookedUp; // the clean-up has reached the room lookup, which fails
    await new Promise((r) => setTimeout(r, 50)); // a bounded wait for what must NOT happen: a line with the key
  } finally {
    Object.assign(console, { error, warn, log });
  }
  assert.ok(!said.join("\n").includes("mbr_"));
});

// ----- the rooms command -----

test("rooms shows when an ended room ended and when it will be deleted; clean still deletes gone rooms at once", async () => {
  const real = Date.now();
  const iso = (days) => new Date(real - days * DAY).toISOString();
  await save([
    { id: "Ended00001", label: "Me", url: link("Ended00001", "a"), joined_at: iso(50), ended_at: iso(10) },
    { id: "Open000001", label: "Me", url: link("Open000001", "b"), joined_at: iso(1) },
  ]);
  // the ended room is 404 now; the date shown is when it was first found ended
  answer.Ended00001 = "gone";
  const out = [];
  const io = { out: (s) => out.push(s), err() {}, stdin: async () => "", isTTY: false };
  assert.equal(await run(["rooms"], io), 0);
  const day = (days) => iso(days).slice(0, 10);
  assert.match(out.join(""), new RegExp(`Ended00001 .*ended ${day(10)}, deleted here after ${day(10 - 90)}`));
  assert.doesNotMatch(out.join(""), /Open000001 .*ended/);
  const t = [];
  assert.equal(await run(["rooms", "clean"], { ...io, out: (s) => t.push(s) }), 0);
  assert.match(t.join(""), /removed Ended00001/);
  assert.deepEqual((await saved()).map((r) => r.id), ["Open000001"]);
});

// Found by the independent review of the whole branch. One "not found" can be wrong about the room:
// a session pointed at another server (MDSHARE_URL on staging or a local site) asks a server that has
// never had it. A room that answers again is not ended, and must not lose its link 90 days later.
test("a room marked ended that answers again is not ended: the mark is cleared, and nothing is deleted at day 90", async () => {
  await save([{ id: "BackRoom01", label: "Me", url: link("BackRoom01", "a"), joined_at: ago(3) }], { logDaysAgo: { BackRoom01: 1 } });
  answer.BackRoom01 = "gone";
  await assert.rejects(handleTool("room_status", { room: "BackRoom01" }));
  assert.ok((await saved())[0].ended_at, "marked");
  answer.BackRoom01 = "open";
  await handleTool("room_status", { room: "BackRoom01" });
  assert.equal((await saved())[0].ended_at, undefined, "the room answered: it has not ended");
  await cleanupRooms(NOW + 91 * DAY);
  assert.equal((await saved()).length, 1, "the link is kept");
  assert.equal(await exists(logOf("BackRoom01")), true, "and its log");
});

test("a room that was never marked costs no write when it answers", async () => {
  await save([{ id: "OpenRoom01", label: "Me", url: link("OpenRoom01", "b"), joined_at: ago(3) }]);
  const before = await readFile(join(store, "rooms.json"), "utf-8");
  await handleTool("room_status", { room: "OpenRoom01" });
  assert.equal(await readFile(join(store, "rooms.json"), "utf-8"), before);
});
