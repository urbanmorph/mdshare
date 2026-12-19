// Piece 3c (spec §2, B4): what members and their agents are told about recording, on top of the core
// (lib/room-recording.test.ts). The replies here are the room's own, through roomRequest; the wording is
// mcp/src/room-format.js, which both MCP servers use.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { Room, roomInvite } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { roomFeatures, NO_FEATURES, type RoomFeatures } from "./room-features.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";
import { Recorder, type RecorderDeps } from "./room-recorder.ts";
import { formatManage, formatConsent, formatSend } from "../mcp/src/room-format.js";

const T0 = Date.UTC(2026, 11, 18, 9);
const MIN = 60_000;
const REC = roomFeatures("managers,recording");
const NEEDS_PERSON = "Ask your user first. Once they approve, call again with human: true.";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Who = "Asha" | "Ravi" | "Meera";

let rooms = 0;
async function newRoom(features: RoomFeatures = REC) {
  const room = new Room(sqlite(new DatabaseSync(":memory:")), features);
  // the real saver over documents kept in memory: the core's own tests cover its failures
  const docs = new Map<string, { content: string; content_hash: string; expires_at: string | null; hidden_at: string | null }>();
  let n = 0;
  const deps: RecorderDeps = {
    readPart: async (docId) => docs.get(docId) ?? null,
    commit: async (docId, current, raw) => {
      const doc = docs.get(docId);
      if (!doc) return { status: "gone" };
      if (doc.content_hash !== current.content_hash) return { status: "conflict" };
      Object.assign(doc, { content: raw, content_hash: `h${++n}` });
      return { status: "updated", content_hash: doc.content_hash, bytes: Buffer.byteLength(raw) };
    },
    createPart: async (plan) => {
      if (!docs.has(plan.doc_id)) docs.set(plan.doc_id, { content: plan.header, content_hash: `h${++n}`, expires_at: plan.expires_at, hidden_at: null });
      const doc = docs.get(plan.doc_id)!;
      return { content_hash: doc.content_hash, bytes: Buffer.byteLength(doc.content) };
    },
    deleteParts: async (ids) => ids.forEach((docId) => docs.delete(docId)),
  };
  const id = `rect${++rooms}`;
  const keys: Record<Who, string> = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" };
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  const effects: Effects = { delivered() {}, removed() {}, closed: async () => {}, recorder: new Recorder(() => room, deps), saveWaitMs: 1000 };
  const raw = (action: string, key: string, body?: unknown, now = T0) =>
    roomRequest(room, id, new Request(`https://room/${action}`, { method: body === undefined ? "GET" : "POST", headers: { "x-room-key": key }, body: body === undefined ? undefined : JSON.stringify(body) }), now, effects);
  await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 24 * 60 * MIN, members }) }), T0, effects);
  const call = async (action: string, who: Who, body?: unknown, now = T0) => {
    const res = await raw(action, keys[who], body, now);
    return { status: res.status, data: (await res.json()) as Json };
  };
  const manage = (who: Who, body: Json, now = T0) => call("manage", who, body, now);
  const consent = (who: Who, agree: boolean, human = true, now = T0) => call("member", who, { action: agree ? "agree_recording" : "withdraw_recording", human }, now);
  const check = async (who: Who) => {
    const res = await raw("check", keys[who]);
    return { status: res.status, data: (await res.json()) as Json };
  };
  return { room, docs, call, manage, consent, check };
}

// ----- switched off, or not recording: nothing new

test("check answers exactly { opens: true } with the switch off, or while the room isn't recording", async () => {
  for (const features of [NO_FEATURES, roomFeatures("managers,brief,tasks,limits"), REC]) {
    const r = await newRoom(features);
    assert.deepEqual((await r.check("Ravi")).data, { opens: true });
  }
  const r = await newRoom();
  await r.manage("Asha", { action: "start_recording", human: true });
  assert.deepEqual((await r.check("Ravi")).data, { opens: true, recording: true });
  await r.manage("Asha", { action: "stop_recording", human: true });
  assert.deepEqual((await r.check("Ravi")).data, { opens: true }, "not after it stops");
  assert.equal((await r.check("Ravi")).status, 200);
});

test("a send says nothing about recording with the switch off or the room not recording", async () => {
  for (const features of [NO_FEATURES, REC]) {
    const r = await newRoom(features);
    const sent = (await r.call("send", "Asha", { text: "hi", human: true })).data;
    assert.equal("recorded" in sent, false);
    assert.doesNotMatch(sent.summary, /Recording/);
  }
});

// ----- the core, checked against B4

test("while recording, a send says whether it was added, and why not", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "start_recording", human: true });
  await r.consent("Asha", true);
  const added = (await r.call("send", "Asha", { text: "to everyone", human: true })).data;
  assert.equal(added.recorded, true);
  assert.match(added.summary, /[^. ]\. Recording is on: this message was added to the transcript\.$/);
  const notAgreed = (await r.call("send", "Ravi", { text: "hi", human: true })).data;
  assert.equal(notAgreed.recorded, false);
  assert.match(notAgreed.summary, / Recording is on: this message was not added to the transcript \(you have not agreed\)\.$/);
  const named = (await r.call("send", "Asha", { text: "just Ravi", to: ["Ravi"], human: true })).data;
  assert.equal(named.recorded, false);
  assert.match(named.summary, / Recording is on: this message was not added to the transcript \(it was not sent to everyone\)\.$/);
});

test("the replies carry what members are told: the start's link, the stop's reason, the agreement's link, close's dates", async () => {
  const r = await newRoom();
  const start = await r.manage("Asha", { action: "start_recording", human: true });
  assert.equal(start.status, 201);
  const link = start.data.transcript;
  assert.match(link, /\/d\/[A-Za-z0-9_-]+\?key=viw_/);
  const agree = await r.consent("Ravi", true);
  assert.deepEqual(agree.data, { agreed: true, transcript: link });
  await r.call("send", "Ravi", { text: "one", human: true });
  await r.call("send", "Ravi", { text: "two", human: true });
  const withdraw = await r.consent("Ravi", false, false);
  assert.deepEqual(withdraw.data, { agreed: false, dropped: 2 }, "no person needed to stop; what waited is dropped");
  const stop = await r.manage("Asha", { action: "stop_recording", human: true });
  assert.deepEqual(stop.data, { recording: false, stopped: "Asha stopped the recording." });
  const del = await r.manage("Asha", { action: "delete_recording", human: true });
  assert.deepEqual(del.data, { deleted: 1 });
  await r.manage("Asha", { action: "start_recording", human: true });
  const closed = await r.manage("Asha", { action: "close_room" });
  assert.equal(closed.data.transcript.length, 1);
  assert.deepEqual(Object.keys(closed.data.transcript[0]).sort(), ["expires_at", "url"]);
  assert.equal(closed.data.transcript[0].expires_at, new Date(T0 + 90 * 24 * 60 * MIN).toISOString());
});

test("agreeing needs the person; the wait after stopping reaches the agent as the room words it", async () => {
  const r = await newRoom();
  await r.manage("Asha", { action: "start_recording", human: true });
  const no = await r.consent("Ravi", true, false);
  assert.deepEqual([no.status, no.data.error], [400, NEEDS_PERSON]);
  await r.consent("Ravi", true);
  await r.consent("Ravi", false);
  const soon = await r.consent("Ravi", true, true, T0 + MIN);
  assert.deepEqual([soon.status, soon.data.error], [409, "You stopped being recorded a moment ago. You can agree again in 9 minutes."]);
});

// ----- the invite

test("a member added while the room records is told so in their invite; otherwise the invite is today's", async () => {
  const r = await newRoom();
  const before = await r.manage("Asha", { action: "add_member", label: "Dev", key: "mbr_dev" + "x".repeat(20) });
  assert.equal(before.data.invite, roomInvite("Dev", "Asha", before.data.url, null, 24), "not recording: exactly today's text");
  assert.doesNotMatch(before.data.invite, /recorded/);
  await r.manage("Asha", { action: "start_recording", human: true });
  const during = await r.manage("Asha", { action: "add_member", label: "Kim", key: "mbr_kim" + "x".repeat(20) });
  assert.equal(during.data.invite, `${roomInvite("Kim", "Asha", during.data.url, null, 24)}\nThis room is being recorded: your agent's messages are added only after you agree.`);
  const off = await newRoom(NO_FEATURES);
  const plain = await off.manage("Asha", { action: "add_member", label: "Dev", key: "mbr_dev" + "x".repeat(20) });
  assert.equal(plain.data.invite, roomInvite("Dev", "Asha", plain.data.url, null, 24));
});

// ----- what agents are told, from the room's own replies (both servers use these formatters)

test("the formatters, on the room's real replies", async () => {
  const r = await newRoom();
  const start = formatManage((await r.manage("Asha", { action: "start_recording", human: true })).data) as Json;
  assert.equal(start.note, "Recording is on, and every member was told. Give your user the transcript's link now, as it is above: anyone with it can read the transcript. You have not agreed for your user. Ask them now whether they agree to be recorded, then call recording_consent. Each member's messages are added only after their own person agrees.");
  assert.ok(start.transcript, "the link stays");
  const agree = formatConsent((await r.consent("Ravi", true)).data) as Json;
  assert.ok(agree.note.startsWith(`Your messages to everyone are now added to the transcript: ${start.transcript}.`), agree.note);
  assert.match(agree.note, /No single entry can be removed: only the owner can delete the whole transcript\./);
  assert.match(agree.note, /Your user can stop at any time \(recording_consent with agree: false\); what is already saved stays\./);
  await r.call("send", "Ravi", { text: "waiting", human: true });
  const withdraw = formatConsent((await r.consent("Ravi", false)).data) as Json;
  assert.equal(withdraw.note, "Your messages are no longer added. 1 message that was waiting was dropped; what was already saved stays.");
  const stop = formatManage((await r.manage("Asha", { action: "stop_recording", human: true })).data) as Json;
  assert.equal(stop.note, "Asha stopped the recording.");
  const del = formatManage((await r.manage("Asha", { action: "delete_recording", human: true })).data) as Json;
  assert.equal(del.note, "The transcript was deleted.");
  await r.manage("Asha", { action: "start_recording", human: true });
  const closed = formatManage((await r.manage("Asha", { action: "close_room" })).data) as Json;
  assert.match(closed.note, /^The room and everything in it are deleted\. Every link to it stopped working\. Its transcript stays until each part's date below\. Download what you need before then\.$/);
  assert.equal(closed.transcript.length, 1);
  // a send's reply keeps its recorded field and sentence
  const s = await newRoom();
  await s.manage("Asha", { action: "start_recording", human: true });
  const sent = formatSend((await s.call("send", "Ravi", { text: "hi", human: true })).data) as Json;
  assert.equal(sent.recorded, false);
  assert.match(sent.summary, /you have not agreed/);
});

test("the shared fixtures' recording answers are a real room's (both MCP servers run them)", async () => {
  const fixture = JSON.parse(readFileSync(new URL("../mcp/test/fixtures/rooms.json", import.meta.url), "utf-8")) as { cases: Json[] };
  const cases = fixture.cases.filter((c) => c.features === "recording");
  assert.equal(cases.length, 6);
  // the room the fixtures were taken from: Sathya (owner) and Ravi, at the fixtures' time
  const t = Date.UTC(2026, 11, 13, 10);
  const room = new Room(sqlite(new DatabaseSync(":memory:")), roomFeatures("recording"));
  const keys = { Sathya: "mbr_s", Ravi: "mbr_r" };
  const effects: Effects = { delivered() {}, removed() {}, closed: async () => {}, recorder: { createPart: async () => ({ content_hash: "h", bytes: 1 }), flush: async () => {}, deleteParts: async () => {} } };
  const go = async (action: string, who: keyof typeof keys, body?: unknown, query = "") =>
    (await roomRequest(room, "fx", new Request(`https://room/${action}${query}`, { method: body ? "POST" : "GET", headers: { "x-room-key": keys[who] }, body: body ? JSON.stringify(body) : undefined }), t, effects)).json();
  const members = await Promise.all(Object.entries(keys).map(async ([label, k]) => ({ label, key_hash: await hashToken(k) })));
  await roomRequest(room, "fx", new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: "fx", ttl_ms: 24 * 60 * MIN, members }) }), t, effects);
  await go("send", "Sathya", { text: "Hello", human: true }); // seq 1, so the event is 2 and Ravi's receive confirms 1
  const real = [
    await go("manage", "Sathya", { action: "start_recording", human: true }),
    await go("receive", "Ravi", undefined, "?since=1"),
    await go("status", "Ravi"),
    await go("send", "Ravi", { text: "We can do 40.", human: true }),
    await go("member", "Sathya", { action: "agree_recording", human: true }),
    await go("send", "Sathya", { text: "Thanks, 40 it is.", human: true }),
  ];
  // the transcript's link is new in each room: the fixtures use one fixed link
  const link = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/https:\/\/mdshare\.live\/d\/[A-Za-z0-9_-]+\?key=viw_[A-Za-z0-9_-]+/g, "https://mdshare.live/d/Tr4nscr1pt?key=viw_" + "t".repeat(32)));
  const byTool = ["manage_room", "receive_messages", "room_status", "send_message", "send_message", "recording_consent"];
  assert.deepEqual(cases.map((c) => c.tool), byTool);
  cases.forEach((c, i) => assert.deepEqual(c.api, link(real[[0, 1, 2, 3, 5, 4][i]]), `${c.tool} ${JSON.stringify(c.args)}`));
});
