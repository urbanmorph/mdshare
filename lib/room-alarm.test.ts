// The room's alarm (lib/room-alarm.ts): it expires messages, saves the recording, writes the usage
// counts and sets itself again. A thrown alarm is retried a few times and then dropped, and a room
// with no alarm expires nothing: so whatever fails inside, it must end by setting the next one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Room } from "./room.ts";
import { roomAlarm, type AlarmEffects } from "./room-alarm.ts";
import { ALL_FEATURES } from "./room-features.ts";
import { sqlite } from "./test-room-sql.ts";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;

function setup(over: Partial<AlarmEffects> = {}) {
  let room: Room | null = new Room(sqlite(), ALL_FEATURES);
  room.create("alarm", ["Asha", "Ravi"].map((label, i) => ({ label, keyHash: `h${i}` })), 60 * MIN, T0);
  const gone = new Room(sqlite(), ALL_FEATURES); // what a closed room looks like: no tables
  const log: string[] = [];
  const alarms: number[] = [];
  const fx: AlarmEffects = {
    room: () => room ?? gone,
    syncSockets: () => void log.push("sockets"),
    pushEvents: () => void log.push("push"),
    emptyTrash: async () => void log.push("trash"),
    wipe: async () => void log.push("wipe"),
    tellExpired: (senders) => void log.push(`expired:${senders.join()}`),
    flushStats: async () => void log.push("stats"),
    save: async () => void log.push("save"),
    setAlarm: async (at) => void alarms.push(at),
    ...over,
  };
  return { fx, log, alarms, room: () => room!, close: () => (room = null) };
}

test("the alarm sweeps, pushes new events before it waits, saves, and sets the next alarm", async () => {
  const { fx, log, alarms, room } = setup();
  room().send(room().memberAt(0)!, "expires unread", undefined, T0, true);
  const now = T0 + 61 * MIN;
  await roomAlarm(fx, now);
  assert.deepEqual(log.slice(0, 3), ["sockets", "push", "trash"], "events made by the sweep are pushed before the first wait");
  assert.ok(log.includes("expired:0"), "the sender is told their message expired");
  assert.ok(log.indexOf("save") < log.lastIndexOf("push"), "and events the save made are pushed after it");
  assert.equal(alarms.length, 1);
  assert.ok(alarms[0] >= now + 1000);
});

test("a failed stats write, or a failed save, never throws out of the alarm, and the alarm is still set, not a second later", async () => {
  for (const broken of ["flushStats", "save"] as const) {
    const { fx, alarms, room } = setup({ [broken]: async () => Promise.reject(new Error("the database is down")) });
    room().send(room().memberAt(0)!, "counted", undefined, T0, true);
    const now = T0 + 11 * MIN; // the usage counts are due
    await assert.doesNotReject(roomAlarm(fx, now), broken);
    assert.equal(alarms.length, 1, broken);
    if (broken === "flushStats") assert.ok(alarms[0] >= now + 60_000, "the counts stay due: wait a minute, not a second, before the next try");
  }
});

test("a room closed while the alarm waited: nothing throws, and no alarm is set for a room that is gone", async () => {
  for (const during of ["emptyTrash", "save", "flushStats"] as const) {
    const s = setup();
    s.room().send(s.room().memberAt(0)!, "x", undefined, T0, true);
    s.fx[during] = async () => {
      s.close();
    };
    await assert.doesNotReject(roomAlarm(s.fx, T0 + 11 * MIN), during);
    assert.deepEqual(s.alarms, [], during);
  }
});

test("a room quiet for long enough is wiped, and nothing else runs", async () => {
  const { fx, log, alarms } = setup();
  await roomAlarm(fx, T0 + 30 * 24 * 60 * MIN);
  assert.ok(log.includes("wipe"));
  assert.ok(!log.includes("save") && !log.includes("stats"));
  assert.deepEqual(alarms, []);
});

test("a setAlarm that fails does throw: Cloudflare then runs the alarm again, and a room is never left without one", async () => {
  const { fx } = setup({ setAlarm: async () => Promise.reject(new Error("storage")) });
  await assert.rejects(roomAlarm(fx, T0 + MIN), /storage/);
});

// A save run can outlast the alarm's wait for it. The next alarm must not come a second later, again
// and again, until the run ends: each one is a billed wake and a storage write.
test("a save still running when the alarm stops waiting: the next alarm is a minute away, from the time it is now", async () => {
  const { fx, alarms, room } = setup({ save: async () => false, clock: () => T0 + 11 * MIN + 19_000 });
  room().send(room().memberAt(0)!, "x", undefined, T0, true);
  await roomAlarm(fx, T0 + 11 * MIN);
  assert.equal(alarms.length, 1);
  assert.ok(alarms[0] >= T0 + 11 * MIN + 19_000 + 60_000, "a minute after now, not a second after the alarm began");
});

test("the next alarm is never set in the past, however long the alarm's own waits took", async () => {
  const late = T0 + 11 * MIN + 25_000;
  const { fx, alarms, room } = setup({ clock: () => late });
  room().send(room().memberAt(0)!, "x", undefined, T0, true);
  await roomAlarm(fx, T0 + 11 * MIN);
  assert.ok(alarms[0] >= late + 1000);
});

// The sweep uses the time the alarm began; the last look uses the time after its waits. If the room's
// delete time falls between the two, the last look says "delete everything": the alarm must come back
// for that at once, not end with no alarm (a room with no alarm is never deleted).
test("a room whose delete time passed while the alarm waited: the alarm comes back for it", async () => {
  const late = T0 + 400 * 24 * 60 * MIN;
  const { fx, alarms, log } = setup({ clock: () => late });
  await roomAlarm(fx, T0 + MIN);
  assert.ok(!log.includes("wipe"), "not at the time the alarm began");
  assert.deepEqual(alarms, [late + 1000]);
});
