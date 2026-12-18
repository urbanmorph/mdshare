// Piece 3b of the rooms work (spec B6): recording. Consent per sender, the outbox, the saver with
// exactly-once saving, parts, the reasons a recording stops, deleting, and closing. The database
// steps are paused in these tests, so every "after the wait" case is forced, not hoped for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, ROOM } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { Recorder, type RecorderDeps } from "./room-recorder.ts";
import { ALL_FEATURES, roomFeatures, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Doc = { content: string; content_hash: string; expires_at: string | null; hidden_at: string | null };

/** The transcript documents, in memory, with each database step pausable and breakable. */
function fakeParts() {
  const docs = new Map<string, Doc>();
  const calls: string[] = [];
  const held = new Map<string, Promise<void>>();
  const fail = new Set<string>();
  let n = 0;
  const step = async (name: string) => {
    calls.push(name);
    await held.get(name);
    if (fail.has(name)) throw new Error(`${name} failed`);
  };
  const deps: RecorderDeps = {
    readPart: async (id) => {
      await step("read");
      const d = docs.get(id);
      return d ? { ...d } : null;
    },
    commit: async (id, current, raw) => {
      await step("commit");
      const d = docs.get(id);
      if (!d) return { status: "gone" };
      if (d.content_hash !== current.content_hash) return { status: "conflict" };
      d.content = raw;
      d.content_hash = `h${++n}`;
      await step("answer"); // the write is in; its answer may still be lost
      return { status: "updated", content_hash: d.content_hash, bytes: Buffer.byteLength(raw) };
    },
    createPart: async (plan) => {
      await step("create");
      if (!docs.has(plan.doc_id)) docs.set(plan.doc_id, { content: plan.header, content_hash: `h${++n}`, expires_at: plan.expires_at, hidden_at: null });
      const d = docs.get(plan.doc_id)!;
      return { content_hash: d.content_hash, bytes: Buffer.byteLength(d.content) };
    },
    deleteParts: async (ids) => {
      await step("delete");
      for (const id of ids) docs.delete(id);
    },
  };
  /** Holds a step until the returned function is called. */
  const hold = (name: string) => {
    let release!: () => void;
    held.set(name, new Promise<void>((r) => (release = r)));
    return () => (held.delete(name), release());
  };
  return { docs, calls, deps, hold, fail, text: () => [...docs.values()].map((d) => d.content) };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

let rooms = 0;
/** A room of Asha (owner), Ravi and Meera with every switch on, its transcript store and its saver. */
async function newRoom(features: RoomFeatures = ALL_FEATURES) {
  const d = new DatabaseSync(":memory:");
  let room = new Room(sqlite(d), features);
  const parts = fakeParts();
  const recorder = new Recorder(() => room, parts.deps);
  const id = `rec${++rooms}`;
  const keys = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const effects: Effects = {
    delivered() {},
    removed() {},
    closed: async () => {
      // what the Durable Object does: everything gone, and a fresh Room object over the empty storage
      for (const t of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) d.exec(`DROP TABLE ${t.name}`);
      room = new Room(sqlite(d), features);
    },
    recorder,
    saveWaitMs: 60,
  };
  const raw = (action: string, key: string, body?: unknown, now = T0, query = "") =>
    roomRequest(
      room,
      id,
      new Request(`https://room/${action}${query}`, { method: body === undefined ? "GET" : "POST", headers: { "x-room-key": key }, body: body === undefined ? undefined : JSON.stringify(body) }),
      now,
      effects
    );
  assert.equal(
    (await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 24 * 60 * MIN, members }) }), T0, effects)).status,
    201
  );
  const call = async (action: string, who: keyof typeof keys, body?: unknown, now = T0, query = "") => {
    const res = await raw(action, keys[who], body, now, query);
    return { status: res.status, data: (await res.json().catch(() => ({}))) as Json };
  };
  const manage = (who: keyof typeof keys, body: Json, now = T0) => call("manage", who, body, now);
  const say = (who: keyof typeof keys, text: string, now = T0, more: Json = {}) => call("send", who, { text, human: true, ...more }, now);
  const outbox = () => (d.prepare("SELECT n, member, body FROM outbox ORDER BY n").all() as { n: number; member: number | null; body: string }[]);
  const rec = () => JSON.parse(String((d.prepare("SELECT v FROM kv WHERE k = 'rec'").get() as { v: string }).v)) as Json;
  /** A recording that is on, with Asha and Ravi agreed. Each call is at T0. */
  const recording = async () => {
    assert.equal((await manage("Asha", { action: "start_recording", human: true })).status, 201);
    for (const who of ["Asha", "Ravi"] as const) assert.equal((await call("member", who, { action: "agree_recording", human: true })).status, 200);
  };
  /** The same storage, opened with other switches: what a deploy that turns one off does. */
  const reopen = (f: RoomFeatures) => void (room = new Room(sqlite(d), f));
  return { d, room: () => room, parts, recorder, call, manage, say, outbox, rec, recording, keys, reopen };
}
const entries = (text: string) => [...text.matchAll(/^### #(\d+) · [^·]+ · (.*)$/gm)].map((m) => [Number(m[1]), m[2]]);

// ----- starting, consent, what is recorded

test("only the owner starts a recording, with their person's approval; everyone else is told, with the link", async () => {
  const { call, manage, parts, rec } = await newRoom();
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  assert.equal((await manage("Ravi", { action: "start_recording", human: true })).status, 403);
  assert.equal((await manage("Asha", { action: "start_recording" })).status, 400);
  const started = await manage("Asha", { action: "start_recording", human: true });
  assert.equal(started.status, 201);
  assert.equal(started.data.recording, true);
  assert.match(started.data.transcript, /^https:\/\/mdshare\.live\/d\/[A-Za-z0-9_-]{10}\?key=viw_/);
  assert.equal(parts.docs.size, 1);
  const [doc] = parts.docs.values();
  assert.match(doc.content, /^# Room transcript, part 1\n\nWritten by an mdshare agent room, from 2026-12-18 09:00 UTC\. Nobody can edit this document\./);
  assert.match(doc.content, /mdshare deletes it on 2027-03-18\./);
  assert.equal(rec().parts_made, 1);
  assert.equal((await manage("Asha", { action: "start_recording", human: true })).status, 409, "already on");
  const told = (await call("receive", "Meera")).data;
  const notice = told.messages.find((m: Json) => m.event === "recording_started");
  assert.match(notice.text, /^Recording is on\. Messages you send to everyone are added to the transcript only after your user agrees\./);
  assert.match(notice.text, /Nobody can change it\. Asha can delete it\./);
  assert.ok(notice.text.includes(started.data.transcript));
  assert.deepEqual(told.room.recording, { on: true, you_agreed: false, transcript: [started.data.transcript] });
  assert.match(told.summary, /Recording is on \(you have not agreed\)/);
});

test("a start whose document can't be made answers 503 and can be tried again; a start cut off by a restart isn't stuck", async () => {
  const { manage, parts, rec, d } = await newRoom();
  parts.fail.add("create");
  assert.equal((await manage("Asha", { action: "start_recording", human: true })).status, 503);
  assert.equal(rec().on, false);
  assert.equal(rec().starting_at, null);
  parts.fail.delete("create");
  // as a restart in the middle leaves it: a start that never finished
  const r = rec();
  d.prepare("UPDATE kv SET v = ? WHERE k = 'rec'").run(JSON.stringify({ ...r, starting_at: T0 }));
  assert.equal((await manage("Asha", { action: "start_recording", human: true }, T0 + 30_000)).status, 409, "a start is under way");
  assert.equal((await manage("Asha", { action: "start_recording", human: true }, T0 + 61_000)).status, 201, "over a minute old: it counts as failed");
});

test("nothing of a member's is recorded before they agree; a message to some members leaves no row and no gap", async () => {
  const { call, say, outbox, manage } = await newRoom();
  await manage("Asha", { action: "start_recording", human: true });
  assert.equal((await call("member", "Ravi", { action: "agree_recording" })).status, 400, "the person must approve");
  assert.equal((await say("Ravi", "before I agreed")).data.recorded, false);
  assert.equal((await call("member", "Ravi", { action: "agree_recording", human: true })).status, 200);
  assert.equal((await say("Ravi", "to everyone")).data.recorded, true);
  assert.equal((await say("Ravi", "only to Asha", T0, { to: ["Asha"] })).data.recorded, false);
  assert.equal((await say("Ravi", "to everyone again")).data.recorded, true);
  assert.equal((await say("Meera", "I never agreed")).data.recorded, false);
  const rows = outbox();
  assert.deepEqual(rows.map((r) => r.n), [1, 2, 3, 4], "numbers run on with no gap");
  assert.match(rows[0].body, /· room\n\n```text\nRecording started\.\n```/);
  assert.match(rows[1].body, /· room\n\n```text\nRavi agreed to be recorded\.\n```/);
  assert.match(rows[2].body, /· ` Ravi ` · marked approved\n\n```text\nto everyone\n```/);
  assert.match(rows[3].body, /to everyone again/);
  assert.ok(!rows.some((r) => /only to Asha|before I agreed|never agreed/.test(r.body)));
});

test("a member who hasn't agreed is never named in the transcript", async () => {
  const { manage, call, outbox } = await newRoom();
  await manage("Asha", { action: "start_recording", human: true });
  await call("member", "Ravi", { action: "agree_recording", human: true });
  await manage("Asha", { action: "add_manager", label: "Meera", human: true });
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  await manage("Asha", { action: "remove_member", label: "Meera" });
  const text = outbox().map((r) => r.body).join("\n");
  assert.match(text, /A member is now a manager of this room\./);
  assert.match(text, /Ravi is now a manager of this room\./);
  assert.match(text, /A member removed a member\./);
  assert.ok(!/Meera|Asha/.test(text), "neither Meera nor Asha agreed");
});

test("withdrawing drops the member's waiting messages, also when no save is running; the line that says so stays", async () => {
  const { call, say, outbox, recording, room } = await newRoom();
  await recording();
  await say("Ravi", "one");
  await say("Asha", "kept");
  await say("Ravi", "two");
  const left = await call("member", "Ravi", { action: "withdraw_recording" });
  assert.equal(left.status, 200);
  assert.deepEqual(left.data, { agreed: false, dropped: 2 });
  const bodies = outbox().map((r) => r.body).join("\n");
  assert.ok(!/```text\n(one|two)\n/.test(bodies));
  assert.match(bodies, /```text\nkept\n/);
  assert.match(bodies, /Ravi stopped being recorded\./);
  assert.equal((await say("Ravi", "after")).data.recorded, false);
  assert.equal((await call("member", "Ravi", { action: "withdraw_recording" })).status, 409);
  assert.deepEqual(room().status(room().memberAt(1)!, T0).room!.recording, { on: true, you_agreed: false, transcript: room().transcript().map((p) => p.url) });
});

// ----- the saver

test("entries are saved after 10 minutes, or at once when 50 wait; then the room keeps nothing of them", async () => {
  const { say, outbox, recording, recorder, parts, room } = await newRoom();
  await recording();
  await say("Asha", "hello");
  await recorder.flush(T0 + 9 * MIN);
  assert.deepEqual(parts.calls.filter((c) => c === "commit"), [], "not due yet");
  room().takeStats(); // the usage counts have their own wake-up time: out of the way
  assert.equal(room().nextWake(T0).nextAt, T0 + 10 * MIN, "the alarm is set for the save");
  await recorder.flush(T0 + 10 * MIN);
  assert.equal(outbox().length, 0);
  const [text] = parts.text();
  assert.deepEqual(entries(text), [[1, "room"], [2, "room"], [3, "room"], [4, "` Asha ` · marked approved"]]);
  assert.match(text, /```text\nhello\n```/);
  // 50 waiting: due now
  for (let i = 0; i < 50; i++) room().send(room().memberAt(0)!, `m${i}`, undefined, T0 + 11 * MIN, true);
  room().takeStats();
  assert.equal(room().nextWake(T0 + 11 * MIN).nextAt, T0 + 11 * MIN);
  await recorder.flush(T0 + 11 * MIN);
  assert.equal(outbox().length, 0);
  assert.equal(entries(parts.text()[0]).length, 54);
  room().takeStats();
  assert.equal(room().nextWake(T0 + 12 * MIN).nextAt! > T0 + 12 * MIN, true, "nothing waits: no save is due");
});

test("exactly once: a write that landed but whose answer was lost is not written again", async () => {
  const { say, outbox, recording, recorder, parts, rec } = await newRoom();
  await recording();
  await say("Asha", "only once");
  parts.fail.add("answer");
  await recorder.flush(T0 + 10 * MIN);
  assert.equal(rec().saving.upto, 4, "the outcome isn't known");
  assert.equal(outbox().length, 4, "so nothing is dropped yet");
  parts.fail.delete("answer");
  await say("Ravi", "the next one", T0 + 11 * MIN);
  await recorder.flush(T0 + 30 * MIN);
  const text = parts.text()[0];
  assert.equal(text.match(/only once/g)!.length, 1);
  assert.deepEqual(entries(text).map((e) => e[0]), [1, 2, 3, 4, 5]);
  assert.equal(outbox().length, 0);
  assert.equal(rec().saving, null);
});

test("exactly once: a write that failed is written once on the next try, and tries are spaced", async () => {
  const { say, outbox, recording, recorder, parts, rec, room } = await newRoom();
  await recording();
  await say("Asha", "after a failure");
  parts.fail.add("commit");
  await recorder.flush(T0 + 10 * MIN);
  assert.equal(rec().fails, 1);
  assert.equal(rec().retry_at, T0 + 12 * MIN);
  room().takeStats();
  assert.equal(room().nextWake(T0 + 10 * MIN).nextAt, T0 + 12 * MIN, "the alarm waits for the retry time, not a second");
  parts.fail.delete("commit");
  const before = parts.calls.length;
  await recorder.flush(T0 + 11 * MIN);
  assert.equal(parts.calls.length, before, "too early: no try");
  await recorder.flush(T0 + 12 * MIN);
  assert.equal(parts.text()[0].match(/after a failure/g)!.length, 1);
  assert.equal(outbox().length, 0);
  assert.deepEqual([rec().fails, rec().retry_at], [0, null]);
  room().takeStats();
  assert.ok(room().nextWake(T0 + 13 * MIN).nextAt! > T0 + 13 * MIN, "no alarm in the past once it has saved");
});

test("five failures in a row stop the recording, and say how many messages were not saved", async () => {
  const { say, recording, recorder, parts, rec, call, outbox } = await newRoom();
  await recording();
  await say("Asha", "lost");
  parts.fail.add("read");
  let now = T0 + 10 * MIN;
  for (let i = 1; i <= 5; i++) {
    await recorder.flush(now);
    now = (rec().retry_at ?? now) as number;
  }
  assert.equal(rec().on, false);
  assert.deepEqual([rec().stopped.why, rec().stopped.lost], ["save_failed", 4]);
  assert.ok(now - (T0 + 10 * MIN) >= 20 * MIN, "about 20 minutes of tries, not seconds");
  assert.equal(outbox().length, 0);
  const told = (await call("receive", "Meera", undefined, now)).data.messages.find((m: Json) => m.event === "recording_stopped");
  assert.equal(told.text, "Recording stopped: mdshare couldn't save to the transcript. 4 messages were not saved.");
  assert.equal((await call("status", "Ravi", undefined, now)).data.room.recording.on, false);
});

test("a member withdraws during a save: what is in that save is kept, what came later is dropped", async () => {
  const { call, say, outbox, recording, recorder, parts } = await newRoom();
  await recording();
  await say("Ravi", "in the save");
  const release = parts.hold("commit");
  const saving = recorder.flush(T0 + 10 * MIN);
  await tick();
  await say("Ravi", "after the save began", T0 + 10 * MIN);
  assert.deepEqual((await call("member", "Ravi", { action: "withdraw_recording" }, T0 + 10 * MIN)).data, { agreed: false, dropped: 1 });
  release();
  await saving;
  assert.match(parts.text()[0], /in the save/);
  assert.ok(!outbox().some((r) => /after the save began/.test(r.body)));
});

test("a member withdraws during a save that then fails: their messages are dropped before the retry", async () => {
  const { call, say, outbox, recording, recorder, parts } = await newRoom();
  await recording();
  await say("Ravi", "mine");
  await say("Asha", "hers");
  const release = parts.hold("commit");
  parts.fail.add("commit");
  const saving = recorder.flush(T0 + 10 * MIN);
  await tick();
  await call("member", "Ravi", { action: "withdraw_recording" }, T0 + 10 * MIN);
  release();
  await saving;
  parts.fail.delete("commit");
  await recorder.flush(T0 + 12 * MIN);
  const text = parts.text()[0];
  assert.ok(!/```text\nmine\n/.test(text), "Ravi withdrew before it was ever written");
  assert.match(text, /```text\nhers\n/);
  assert.match(text, /Ravi stopped being recorded\./);
  assert.equal(outbox().length, 0);
});

// ----- parts

test("a removal starts a new part: nothing sent afterwards reaches the part the removed member can open", async () => {
  const { manage, say, recording, recorder, parts, call, rec } = await newRoom();
  await recording();
  await call("member", "Meera", { action: "agree_recording", human: true });
  await say("Asha", "while Meera was here");
  // the save is reading part 1 when Meera is removed and Ravi writes
  const release = parts.hold("read");
  const saving = recorder.flush(T0 + 10 * MIN);
  await tick();
  assert.equal((await manage("Asha", { action: "remove_member", label: "Meera" }, T0 + 10 * MIN)).status, 200);
  await say("Ravi", "after Meera left", T0 + 10 * MIN);
  release();
  await saving;
  const [part1, part2] = parts.text();
  assert.equal(parts.docs.size, 2);
  assert.ok(!/after Meera left/.test(part1), "part 1 gets nothing sent after the removal");
  assert.match(part2, /^# Room transcript, part 2\n/);
  assert.match(part2, /after Meera left/);
  assert.equal(rec().parts_made, 2);
  const got = (await call("receive", "Ravi", undefined, T0 + 10 * MIN)).data;
  assert.equal(got.room.recording.transcript.length, 2);
  assert.ok(got.messages.some((m: Json) => m.event === "recording_part"), "the members are given the new part's link");
});

test("leaving starts a new part too", async () => {
  const { call, recording, rec } = await newRoom();
  await recording();
  assert.equal((await call("member", "Meera", { action: "leave" })).status, 200);
  assert.equal(rec().roll, true);
});

test("an unknown save followed by a removal: the old part is settled first, and nothing is written twice", async () => {
  const { manage, say, recording, recorder, parts, outbox, rec, call } = await newRoom();
  await recording();
  await call("status", "Meera"); // she has used her link, so she may hold the transcript's
  await say("Asha", "written once");
  parts.fail.add("answer"); // it lands in part 1, the answer is lost
  await recorder.flush(T0 + 10 * MIN);
  parts.fail.delete("answer");
  await manage("Asha", { action: "remove_member", label: "Meera" }, T0 + 11 * MIN);
  await say("Asha", "for part 2", T0 + 11 * MIN);
  await recorder.flush(T0 + 30 * MIN);
  const [part1, part2] = parts.text();
  assert.equal((part1 + part2).match(/written once/g)!.length, 1);
  assert.match(part1, /written once/);
  assert.match(part2, /for part 2/);
  assert.equal(outbox().length, 0);
  assert.equal(rec().saving, null);
});

test("a part closes at 256 KB and at 30 days; the tenth part is the last", async () => {
  const { say, recording, recorder, parts, rec, d, room, call } = await newRoom();
  await recording();
  // 30 days old (the others are still around: a message to members who are all away is refused)
  await call("status", "Ravi", undefined, T0 + 30 * DAY);
  await say("Asha", "a month later", T0 + 30 * DAY);
  await recorder.flush(T0 + 30 * DAY, true);
  assert.equal(parts.docs.size, 2);
  assert.match(parts.text()[1], /a month later/);
  // full: the next entry would pass 256 KB
  d.prepare("UPDATE parts SET bytes = ? WHERE part = 2").run(ROOM.rec.partBytes - 10);
  await say("Asha", "does not fit", T0 + 30 * DAY + MIN);
  await recorder.flush(T0 + 30 * DAY + MIN, true);
  assert.equal(parts.docs.size, 3);
  assert.match(parts.text()[2], /does not fit/);
  // the cap
  d.prepare("UPDATE kv SET v = ? WHERE k = 'rec'").run(JSON.stringify({ ...rec(), parts_made: 10, roll: true }));
  room().send(room().memberAt(0)!, "no room left", undefined, T0 + 30 * DAY + 2 * MIN, true);
  await recorder.flush(T0 + 30 * DAY + 2 * MIN, true);
  assert.deepEqual([rec().on, rec().stopped.why], [false, "parts_full"]);
  assert.equal(parts.docs.size, 3);
});

for (const [why, harm, said] of [
  ["deleted", (doc: Doc, docs: Map<string, Doc>) => docs.clear(), "the transcript was deleted"],
  ["expired", (doc: Doc) => (doc.expires_at = new Date(T0 + MIN).toISOString()), "the transcript expired"],
  ["under_review", (doc: Doc) => (doc.hidden_at = new Date(T0).toISOString()), "readers reported the transcript, and mdshare is reviewing it"],
  ["changed", (doc: Doc) => (doc.content_hash = "someone-else"), "the transcript was changed from outside the room"],
] as const) {
  test(`a transcript that is ${why} stops the recording, and says why`, async () => {
    const { say, recording, recorder, parts, rec, call } = await newRoom();
    await recording();
    await say("Asha", "x");
    harm([...parts.docs.values()][0], parts.docs);
    await recorder.flush(T0 + 10 * MIN);
    assert.deepEqual([rec().on, rec().stopped.why], [false, why]);
    const told = (await call("receive", "Meera", undefined, T0 + 10 * MIN)).data.messages.find((m: Json) => m.event === "recording_stopped");
    assert.ok(told.text.startsWith(`Recording stopped: ${said}.`), told.text);
  });
}

test("200 entries waiting stop the recording", async () => {
  const { recording, room, rec, outbox } = await newRoom();
  await recording();
  const asha = room().memberAt(0)!;
  const read = (idx: number) => room().receive(room().memberAt(idx)!, room().receive(room().memberAt(idx)!, 0, T0).cursor, T0);
  for (let i = 0; i < 197; i++) {
    room().send(asha, `m${i}`, undefined, T0 + i, true);
    // the others keep up, so the 100 waiting-messages cap isn't what stops it
    if (i % 40 === 39) for (const idx of [1, 2]) read(idx);
  }
  assert.equal(outbox().length, 200);
  assert.equal(rec().on, true);
  room().send(asha, "one too many", undefined, T0 + 500, true);
  assert.deepEqual([rec().on, rec().stopped.why, rec().stopped.lost], [false, "save_failed", 200]);
  assert.equal(outbox().length, 0);
});

// ----- stopping, closing, deleting

test("stopping saves what waits first, clears every agreement, and a new recording is a new part", async () => {
  const { manage, say, recording, parts, rec, call, outbox } = await newRoom();
  await recording();
  await say("Ravi", "the last word");
  assert.equal((await manage("Meera", { action: "stop_recording", human: true })).status, 403);
  assert.equal((await manage("Asha", { action: "stop_recording" })).status, 400);
  const stopped = await manage("Asha", { action: "stop_recording", human: true });
  assert.equal(stopped.status, 200);
  assert.deepEqual(stopped.data.recording, false);
  const text = parts.text()[0];
  assert.match(text, /the last word/);
  assert.match(text, /```text\nRecording stopped by Asha\.\n```\n$/);
  assert.equal(outbox().length, 0);
  assert.deepEqual([rec().on, rec().stopped.why, rec().stopped.lost], [false, "by", 0]);
  assert.equal((await manage("Asha", { action: "stop_recording", human: true })).status, 409, "a second stop finds nothing to stop");
  assert.equal((await say("Ravi", "after the stop")).data.recorded, undefined);
  // a new recording: a new part, and nobody has agreed yet
  const again = await manage("Asha", { action: "start_recording", human: true });
  assert.equal(again.status, 201);
  assert.equal(parts.docs.size, 2);
  assert.equal((await say("Ravi", "not agreed again yet")).data.recorded, false);
  const st = (await call("status", "Ravi")).data.room.recording;
  assert.deepEqual([st.on, st.you_agreed, st.transcript.length], [true, false, 2]);
});

test("a stop while a save is running waits for it, then saves the rest", async () => {
  const { manage, say, recording, recorder, parts, rec, outbox } = await newRoom();
  await recording();
  await say("Asha", "first batch");
  const release = parts.hold("commit");
  const saving = recorder.flush(T0 + 10 * MIN);
  await tick();
  await say("Asha", "second batch", T0 + 10 * MIN);
  const stopping = manage("Asha", { action: "stop_recording", human: true }, T0 + 10 * MIN);
  await tick();
  release();
  await saving;
  assert.equal((await stopping).status, 200);
  const text = parts.text()[0];
  assert.match(text, /first batch/);
  assert.match(text, /second batch/);
  assert.equal(rec().stopped.lost, 0);
  assert.equal(outbox().length, 0);
});

test("a stop still finishes when the save hangs, and says what was not saved", async () => {
  const { manage, say, recording, parts, rec } = await newRoom();
  await recording();
  await say("Asha", "never written");
  parts.hold("read"); // never released
  const stopped = await manage("Asha", { action: "stop_recording", human: true });
  assert.equal(stopped.status, 200);
  assert.equal(rec().on, false);
  assert.equal(rec().stopped.lost, 5);
});

test("a stop that waited through the recording's own end, and a new start, leaves the new recording on", async () => {
  const { manage, say, recording, recorder, parts, rec, room } = await newRoom();
  await recording();
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  await say("Asha", "x");
  const release = parts.hold("commit");
  const saving = recorder.flush(T0 + 10 * MIN);
  await tick();
  const stopping = manage("Ravi", { action: "stop_recording", human: true }, T0 + 10 * MIN);
  await tick();
  room().stopRecording("deleted", T0 + 10 * MIN); // it ended by itself meanwhile
  assert.equal((await manage("Asha", { action: "start_recording", human: true }, T0 + 10 * MIN)).status, 201);
  release();
  await saving;
  assert.equal((await stopping).status, 409, "that recording had already ended");
  assert.equal(rec().on, true, "the new one is untouched");
});

test("closing the room saves first, and still closes when the save hangs", async () => {
  const one = await newRoom();
  await one.recording();
  await one.say("Asha", "saved at the close");
  const closed = await one.manage("Asha", { action: "close_room" });
  assert.equal(closed.status, 200);
  assert.match(one.parts.text()[0], /saved at the close/);
  assert.equal(closed.data.transcript.length, 1);
  assert.match(closed.data.transcript[0].url, /^https:\/\/mdshare\.live\/d\//);
  assert.equal(one.room().exists(), false);

  const two = await newRoom();
  await two.recording();
  await two.say("Asha", "x");
  const release = two.parts.hold("read");
  assert.equal((await two.manage("Asha", { action: "close_room" })).status, 200);
  assert.equal(two.room().exists(), false);
  release(); // the save that hung wakes on a room that is gone
  await assert.doesNotReject(two.recorder.flush(T0 + 20 * MIN, true), "a saver that wakes on a closed room does nothing");
});

test("the owner deletes the whole transcript, but only while recording is off", async () => {
  const { manage, recording, parts, call, rec } = await newRoom();
  await recording();
  await manage("Asha", { action: "add_manager", label: "Ravi", human: true });
  assert.equal((await manage("Asha", { action: "delete_recording", human: true })).status, 409, "recording is on");
  await manage("Asha", { action: "stop_recording", human: true });
  assert.equal((await manage("Ravi", { action: "delete_recording", human: true })).status, 403);
  assert.equal((await manage("Asha", { action: "delete_recording" })).status, 400);
  const gone = await manage("Asha", { action: "delete_recording", human: true });
  assert.deepEqual(gone.data, { deleted: 1 });
  assert.equal(parts.docs.size, 0);
  assert.deepEqual((await call("status", "Ravi")).data.room.recording.transcript, []);
  assert.equal(rec().parts_made, 1, "a deleted part still counts toward the room's ten");
});

test("a delete and a start can't run over each other", async () => {
  const { manage, recording, parts } = await newRoom();
  await recording();
  await manage("Asha", { action: "stop_recording", human: true });
  const release = parts.hold("delete");
  const deleting = manage("Asha", { action: "delete_recording", human: true });
  await tick();
  assert.equal((await manage("Asha", { action: "start_recording", human: true })).status, 409, "a delete is running");
  release();
  assert.equal((await deleting).status, 200);
  const hold = parts.hold("create");
  const starting = manage("Asha", { action: "start_recording", human: true });
  await tick();
  assert.equal((await manage("Asha", { action: "delete_recording", human: true })).status, 409, "a start is running");
  hold();
  assert.equal((await starting).status, 201);
});

// ----- the switch, and the cost

test("with the recording switch off there is no such action or field; turned off while recording, it stops", async () => {
  const off = await newRoom(roomFeatures("managers"));
  assert.equal((await off.manage("Asha", { action: "start_recording", human: true })).status, 400);
  assert.equal((await off.call("member", "Ravi", { action: "agree_recording", human: true })).status, 400);
  const st = (await off.call("status", "Ravi")).data;
  assert.equal("recording" in st.room, false);
  assert.equal("recorded" in (await off.say("Ravi", "hi")).data, false);

  // a room that was recording wakes under a deploy with the switch off
  const on = await newRoom();
  await on.recording();
  await on.say("Asha", "waiting");
  const later = new Room(sqlite(on.d), roomFeatures("managers"));
  later.expire(T0 + MIN);
  assert.deepEqual([on.rec().on, on.rec().stopped.why], [false, "off"]);
  assert.equal(on.outbox().length, 0);
});

test("a recording room's calls stay within their SQL statement budget", async () => {
  let n = 0;
  const inner = sqlite();
  const room = new Room({ exec: (q, ...b) => (n++, inner.exec(q, ...b)) }, ALL_FEATURES);
  room.create("cost", ["A", "B", "C", "D", "E", "F", "G", "H"].map((label, i) => ({ label, keyHash: `h${i}` })), 3_600_000, T0);
  const a = room.member("h0")!;
  const b = room.member("h1")!;
  const plan = room.startRecording(a, true, T0);
  room.startDone(plan.gen, a, { content_hash: "h", bytes: 100 }, T0);
  room.agreeRecording(a, true, T0);
  room.send(a, "first", undefined, T0 + 1, true);
  const cost = (f: () => unknown) => ((n = 0), f(), n);
  const sent = cost(() => room.send(a, "hello", undefined, T0 + 2, true));
  const got = cost(() => room.receive(b, 0, T0 + 3));
  const status = cost(() => room.status(b, T0 + 4));
  assert.ok(sent <= 45, `send ran ${sent} statements (budget 45)`);
  assert.ok(got <= 20, `receive ran ${got} statements (budget 20)`);
  assert.ok(status <= 14, `status ran ${status} statements (budget 14, raised for recording)`);
});

// ----- found by the independent review of this piece

// Agreeing covers what a member sends from then on. A message from before a withdrawal must not be
// written just because the save it was in failed, and they agreed again before the retry.
test("a member who withdrew during a save that failed, and agreed again, is still not written from before", async () => {
  const { call, say, recording, recorder, parts, rec, outbox } = await newRoom();
  await recording();
  await say("Ravi", "from before I withdrew");
  parts.fail.add("commit");
  await recorder.flush(T0 + 10 * MIN); // it fails: the outcome is "not landed", but not known yet
  parts.fail.delete("commit");
  assert.deepEqual((await call("member", "Ravi", { action: "withdraw_recording" }, T0 + 10 * MIN)).data, { agreed: false, dropped: 0 });
  assert.deepEqual(rec().saving.gone, [1]);
  // agreeing again at once is refused; ten minutes later it is allowed
  const soon = await call("member", "Ravi", { action: "agree_recording", human: true }, T0 + 11 * MIN);
  assert.equal(soon.status, 409);
  assert.match(soon.data.error, /agree again in 9 minutes/);
  assert.equal((await call("member", "Ravi", { action: "agree_recording", human: true }, T0 + 20 * MIN)).status, 200);
  await say("Ravi", "after I agreed again", T0 + 20 * MIN);
  await recorder.flush(T0 + 31 * MIN);
  const text = parts.text()[0];
  assert.ok(!text.includes("from before I withdrew"), "what he sent before withdrawing was never written");
  assert.match(text, /after I agreed again/);
  assert.equal(outbox().length, 0);
});

test("no name of a member who hasn't agreed is written by any line: leaving, handing over, stopping, adding, managers", async () => {
  const { manage, call, outbox, recorder, parts } = await newRoom();
  await manage("Asha", { action: "start_recording", human: true });
  await call("status", "Ravi");
  await manage("Asha", { action: "add_manager", label: "Meera", human: true });
  await manage("Asha", { action: "remove_manager", label: "Meera", human: true });
  await manage("Asha", { action: "add_member", label: "Dev", key: "mbr_" + "d".repeat(24) });
  await call("member", "Meera", { action: "leave" });
  await manage("Asha", { action: "transfer_owner", label: "Ravi", human: true });
  const lines = outbox().map((r) => r.body).join("\n");
  for (const said of ["A member is now a manager", "A member is no longer a manager", "A member added a member", "A member left the room", "A member handed this room to a member"]) {
    assert.ok(lines.includes(said), said);
  }
  await manage("Ravi", { action: "stop_recording", human: true });
  const all = lines + parts.text().join("\n");
  assert.match(parts.text().join("\n"), /```text\nRecording stopped\.\n```/);
  assert.ok(!/Asha|Ravi|Meera|Dev/.test(all), "nobody agreed, so nobody is named anywhere");
  await recorder.flush(T0 + MIN);
});

test("a member who leaves or is removed takes their waiting messages with them; one who never checked in starts no new part", async () => {
  const { manage, call, say, outbox, recording, rec } = await newRoom();
  await recording();
  await call("member", "Meera", { action: "agree_recording", human: true });
  await say("Ravi", "Ravi's, waiting");
  await say("Meera", "Meera's, waiting");
  await manage("Asha", { action: "remove_member", label: "Ravi" });
  assert.ok(!outbox().some((r) => r.body.includes("Ravi's, waiting")));
  assert.equal(rec().roll, true, "Ravi had the transcript's link: the next save starts a new part");
  await call("member", "Meera", { action: "leave" });
  assert.ok(!outbox().some((r) => r.body.includes("Meera's, waiting")));
  // a member added and removed without ever checking in was never given the link
  const fresh = await newRoom();
  await fresh.recording();
  await fresh.manage("Asha", { action: "add_member", label: "Dev", key: "mbr_" + "d".repeat(24) });
  await fresh.manage("Asha", { action: "remove_member", label: "Dev" });
  assert.equal(fresh.rec().roll, false);
});

test("a stop and a new start during the read wait, or during a failed step: the old run touches nothing of the new recording", async () => {
  for (const held of ["read", "commit"] as const) {
    const { manage, say, recording, recorder, parts, rec, room } = await newRoom();
    await recording();
    await say("Asha", "old");
    const release = parts.hold(held);
    if (held === "commit") parts.fail.add("commit"); // the old run's step will fail after the restart
    const saving = recorder.flush(T0 + 10 * MIN);
    await tick();
    room().stopRecording("deleted", T0 + 10 * MIN);
    assert.equal((await manage("Asha", { action: "start_recording", human: true }, T0 + 10 * MIN)).status, 201);
    const gen = rec().gen;
    release();
    await saving;
    assert.deepEqual([rec().on, rec().gen, rec().fails, rec().stopped], [true, gen, 0, null], `${held}: the new recording is untouched`);
  }
});

test("a start whose room changed during the wait starts nothing: the owner handed the room over, or closed it", async () => {
  const one = await newRoom();
  await one.call("status", "Ravi");
  const release = one.parts.hold("create");
  const starting = one.manage("Asha", { action: "start_recording", human: true });
  await tick();
  assert.equal((await one.manage("Asha", { action: "transfer_owner", label: "Ravi", human: true })).status, 200);
  release();
  assert.equal((await starting).status, 409);
  assert.deepEqual([one.rec().on, one.rec().starting_at], [false, null]);

  const two = await newRoom();
  const hold = two.parts.hold("create");
  const begun = two.manage("Asha", { action: "start_recording", human: true });
  await tick();
  assert.equal((await two.manage("Asha", { action: "close_room" })).status, 200);
  hold();
  assert.equal((await begun).status, 409, "the room is gone: nothing throws, nothing starts");
});

test("a room closed while its transcript was being deleted: nothing throws", async () => {
  const { manage, recording, parts, room } = await newRoom();
  await recording();
  await manage("Asha", { action: "stop_recording", human: true });
  const release = parts.hold("delete");
  const deleting = manage("Asha", { action: "delete_recording", human: true });
  await tick();
  assert.equal((await manage("Asha", { action: "close_room" })).status, 200);
  release();
  assert.equal((await deleting).status, 200);
  assert.equal(room().exists(), false);
});

test("a delete that took over a minute doesn't disturb a recording started meanwhile", async () => {
  const { manage, recording, parts, rec } = await newRoom();
  await recording();
  await manage("Asha", { action: "stop_recording", human: true });
  const release = parts.hold("delete");
  const deleting = manage("Asha", { action: "delete_recording", human: true });
  await tick();
  assert.equal((await manage("Asha", { action: "start_recording", human: true }, T0 + 61_000)).status, 201, "the delete counts as failed after a minute");
  const part = rec().part;
  release();
  await deleting;
  assert.deepEqual([rec().on, rec().part], [true, part], "the new recording keeps its part");
});

// The room restarts between a write and its answer: the saver and the room object are new, the storage is not.
test("a restart between a write and its answer: the next run, with a new saver, writes nothing twice", async () => {
  const { say, recording, recorder, parts, d, outbox } = await newRoom();
  await recording();
  await say("Asha", "survives a restart once");
  parts.fail.add("answer");
  await recorder.flush(T0 + 10 * MIN);
  parts.fail.delete("answer");
  const woken = new Room(sqlite(d), ALL_FEATURES); // the same storage, a new object
  await new Recorder(() => woken, parts.deps).flush(T0 + 30 * MIN);
  assert.equal(parts.text()[0].match(/survives a restart once/g)!.length, 1);
  assert.equal(outbox().length, 0);
});

test("a save that landed after all ends the run of failures", async () => {
  const { say, recording, recorder, parts, rec } = await newRoom();
  await recording();
  await say("Asha", "x");
  parts.fail.add("answer");
  await recorder.flush(T0 + 10 * MIN);
  assert.equal(rec().fails, 1);
  parts.fail.delete("answer");
  await recorder.flush(T0 + 12 * MIN);
  assert.deepEqual([rec().fails, rec().retry_at, rec().saving], [0, null, null]);
});

test("a stop that began but never finished (the room restarted during its last save) is finished by the room itself", async () => {
  const { say, recording, room, rec, call } = await newRoom();
  await recording();
  await say("Asha", "x");
  room().beginStop(room().memberAt(0)!, true, T0 + MIN); // and then nothing: the request died
  assert.equal(rec().on, true);
  room().takeStats();
  assert.equal(room().nextWake(T0 + MIN).nextAt, T0 + 2 * MIN, "the alarm comes back for it");
  await call("status", "Ravi", undefined, T0 + 90_000);
  assert.equal(rec().on, true, "not yet: the stop may still be saving");
  await call("status", "Ravi", undefined, T0 + 2 * MIN);
  assert.deepEqual([rec().on, rec().stopped.why], [false, "by"]);
});

test("a database step that never answers ends the run after its time limit, and the next run goes on", async () => {
  const { say, recording, parts, rec, room } = await newRoom();
  await recording();
  await say("Asha", "slow database");
  const quick = new Recorder(() => room(), parts.deps, () => {}, 40); // 40 ms per step
  const release = parts.hold("read");
  await quick.flush(T0 + 10 * MIN);
  assert.equal(quick.busy, false, "the run ended");
  assert.equal(rec().fails, 1);
  release();
  await quick.flush(T0 + 12 * MIN);
  assert.match(parts.text()[0], /slow database/);
});

test("with the switch turned off, a recording room wakes at once so that what waits is emptied", async () => {
  const on = await newRoom();
  await on.recording();
  await on.say("Asha", "waiting");
  const later = new Room(sqlite(on.d), roomFeatures("managers"));
  later.takeStats();
  assert.equal(later.nextWake(T0 + MIN).nextAt, T0 + MIN);
});

// ----- found by the independent review of the whole branch

// Turning the switch off must not leave a transcript that nobody can delete for 90 days.
test("with the switch turned off, the owner can still delete a transcript the room made; a room with none has no such action", async () => {
  const { manage, call, say, recording, recorder, parts, reopen, rec } = await newRoom();
  await recording();
  await say("Asha", "written before the switch went off");
  await recorder.flush(T0 + 10 * MIN, true);
  assert.equal(parts.text().length, 1);
  reopen(roomFeatures("managers"));
  await call("status", "Ravi", undefined, T0 + 11 * MIN); // any call: the recording stops, the switch is off
  assert.equal(rec().on, false);
  assert.equal((await manage("Ravi", { action: "delete_recording", human: true }, T0 + 12 * MIN)).status, 403, "still the owner's alone");
  assert.equal((await manage("Asha", { action: "delete_recording" }, T0 + 12 * MIN)).status, 400, "still needs the person");
  const done = await manage("Asha", { action: "delete_recording", human: true }, T0 + 12 * MIN);
  assert.deepEqual([done.status, done.data], [200, { deleted: 1 }]);
  assert.equal(parts.text().length, 0, "the document is gone");
  // nothing left to delete: the action is unknown again, as in a room that never recorded
  const unknown = await manage("Asha", { action: "delete_recording", human: true }, T0 + 13 * MIN);
  assert.equal(unknown.status, 400);
  assert.match(unknown.data.error, /^The action must be /);
  assert.ok(!unknown.data.error.includes("recording"));
  for (const action of ["start_recording", "stop_recording"]) {
    assert.match((await manage("Asha", { action, human: true }, T0 + 13 * MIN)).data.error, /^The action must be /, action);
  }
});
