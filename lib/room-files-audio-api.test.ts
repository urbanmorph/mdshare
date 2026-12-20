import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roomRequest } from "./room-api.ts";
import { roomFeatures, NO_FEATURES, type RoomFeatures } from "./room-features.ts";
import { roomHarness, type Json } from "./test-room-harness.ts";

// MP3 files through the room's HTTP handler (lib/room-api.ts), with the `audio` switch off and on:
// upload (lib/room-files.ts checks it and removes its tags), send, download with the headers that keep
// a browser from playing it, the summary's counts, and what happens to a file when the switch changes.

const T0 = Date.UTC(2026, 11, 20, 9);
const HOUR = 3_600_000;
const AUDIO = roomFeatures("audio");
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./test-fixtures/audio/${name}`, import.meta.url)));
/** An ID3v2.3 tag of 465 bytes (cover art), the frames, an ID3v1 tag. */
const TAGGED = fixture("tone-44k-stereo-vbr-id3v23-cover-id3v1.mp3");
const FRAMES = TAGGED.slice(465, TAGGED.length - 128);
const UNTAGGED = fixture("tone-8k-mono-mpeg25-untagged.mp3");
const TODAY =
  "This file isn't text, and only these can be sent: images (PNG, JPEG, WebP, GIF), PDF, Word, Excel and PowerPoint files without macros, and text files (CSV, TSV, JSON, YAML, TXT, Markdown).";

async function newRoom(features: RoomFeatures = AUDIO, keys: Record<string, string> = { Asha: "mbr_asha", Ravi: "mbr_ravi", Meera: "mbr_meera" }) {
  const store = new Map<string, { bytes: Uint8Array; mime: string }>();
  const h = await roomHarness({
    t0: T0,
    prefix: "aud",
    features,
    ttlMs: 24 * HOUR,
    keys,
    effects: () => ({
      putFile: async (id, bytes, mime) => void store.set(id, { bytes, mime }),
      getFile: async (id) => (store.get(id)?.bytes ?? null) as BodyInit | null,
      recorder: { flush: async () => {}, createPart: async () => ({ content_hash: "h1", bytes: 100 }), deleteParts: async () => {} },
    }),
  });
  const upload = async (who: string, bytes: Uint8Array, name: string, now = T0) => {
    const res = await roomRequest(h.room(), h.id, new Request("https://room/upload", { method: "POST", headers: { "x-room-key": keys[who], "x-file-name": encodeURIComponent(name) }, body: new Blob([bytes as BlobPart]) }), now, h.effects);
    return { status: res.status, data: (await res.json()) as Json };
  };
  const send = (who: string, body: Json, now = T0) => h.call("send", who as never, { human: true, ...body }, now);
  const download = (who: string, id: string, now = T0) => h.raw("file", keys[who], undefined, now, { query: `?file=${id}` });
  const trash = () => h.room().takeTrash();
  return { ...h, store, upload, send, download, trash };
}

test("with `audio` off, an MP3 is refused at upload exactly as before, stores nothing, and the summary counts it as before", async () => {
  const r = await newRoom(NO_FEATURES);
  const up = await r.upload("Asha", TAGGED, "jingle.mp3");
  assert.deepEqual([up.status, up.data], [415, { error: TODAY }]);
  assert.equal(r.store.size, 0);
  assert.deepEqual(r.room().summary(T0, null).files, { sent: {}, saved: 0, refused: { not_text: 1 } });
});

test("with `audio` on: upload removes the tags and tells the sender; the receiver downloads only the frames, as an attachment", async () => {
  const r = await newRoom();
  const up = await r.upload("Asha", TAGGED, "Jingle (final).MP3");
  assert.equal(up.status, 201);
  const { file_id, ...rest } = up.data;
  assert.deepEqual(rest, { name: "Jingle (final).mp3", mime: "audio/mpeg", size: FRAMES.length, note: null, location_removed: false, tags_removed: true, incomplete_end_removed: false });
  assert.deepEqual(r.store.get(file_id), { bytes: FRAMES, mime: "audio/mpeg" });
  assert.equal((await r.send("Asha", { text: "the jingle", file_id })).status, 201);
  const got = (await r.call("receive", "Ravi")).data;
  assert.deepEqual(got.messages[0].file, { id: file_id, name: "Jingle (final).mp3", mime: "audio/mpeg", size: FRAMES.length, note: null });
  assert.match(got.messages[0].text, /^the jingle\n\nFile: Jingle \(final\)\.mp3 \(5 KB\)\. Get it with save_attachment/);
  const dl = await r.download("Ravi", file_id);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-type"), "audio/mpeg");
  assert.equal(dl.headers.get("content-disposition"), "attachment; filename*=UTF-8''Jingle%20(final).mp3");
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  assert.equal(dl.headers.get("content-security-policy"), "sandbox; default-src 'none'");
  assert.equal(dl.headers.get("cache-control"), "no-store");
  assert.equal(dl.headers.get("content-length"), String(FRAMES.length));
  assert.deepEqual(new Uint8Array(await dl.arrayBuffer()), FRAMES);
  assert.deepEqual(r.room().summary(T0, null).files, { sent: { audio: 1 }, saved: 1, refused: {} });
  // an MP3 with nothing to remove is stored as it came, and says so
  const plain = await r.upload("Asha", UNTAGGED, "beep.mp3");
  assert.deepEqual([plain.data.tags_removed, plain.data.incomplete_end_removed, plain.data.size], [false, false, UNTAGGED.length]);
});

test("the reply says what was removed: tags, an incomplete end (a file cut off part way through a frame), or both", async () => {
  const r = await newRoom();
  const cut = (await r.upload("Asha", FRAMES.slice(0, FRAMES.length - 50), "cut.mp3")).data;
  assert.deepEqual([cut.tags_removed, cut.incomplete_end_removed], [false, true]);
  const both = (await r.upload("Asha", TAGGED.slice(0, TAGGED.length - 128 - 50), "both.mp3")).data;
  assert.deepEqual([both.tags_removed, both.incomplete_end_removed], [true, true]);
  assert.ok(both.size < FRAMES.length - 50, "only whole frames are kept");
  const png = await r.upload("Asha", Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]), "a.png");
  assert.equal("incomplete_end_removed" in png.data || "tags_removed" in png.data, false, "only an MP3's reply has them");
});

test("with `audio` on, what isn't an MP3 is refused with words the sender can act on, and counted by reason", async () => {
  const r = await newRoom();
  const junk = new Uint8Array([...FRAMES, ...new TextEncoder().encode("PK\x05\x06 a zip's end")]);
  const extra = await r.upload("Asha", junk, "a.mp3");
  assert.deepEqual([extra.status, extra.data.error], [415, "a.mp3 has data that is not audio. Export it again as MP3 and send that."]);
  const wav = await r.upload("Asha", new TextEncoder().encode("RIFF....WAVEfmt "), "b.mp3");
  assert.deepEqual([wav.status, wav.data.error], [415, "b.mp3 isn't a real MP3. Only MP3 audio can be sent; other audio and video can't."]);
  const big = new Uint8Array(5 * 1024 * 1024 + 1);
  big.set(FRAMES);
  assert.deepEqual([(await r.upload("Asha", big, "c.mp3")).status], [413]);
  assert.equal((await r.upload("Asha", new Uint8Array(0), "d.mp3")).status, 413);
  assert.equal(r.store.size, 0);
  assert.deepEqual(r.room().summary(T0, null).files.refused, { mp3_extra: 1, not_mp3: 1, too_large: 1, empty: 1 });
});

test("the switch turned off while an MP3 waits: it can still be saved, and it expires as other files do; new MP3s are refused", async () => {
  const r = await newRoom();
  const { file_id } = (await r.upload("Asha", TAGGED, "jingle.mp3")).data;
  await r.send("Asha", { text: "", file_id });
  r.reopen(NO_FEATURES); // a deploy with the switch off
  const got = (await r.call("receive", "Meera")).data;
  assert.equal(got.messages[0].file.mime, "audio/mpeg");
  const dl = await r.download("Meera", file_id);
  assert.deepEqual([dl.status, dl.headers.get("content-type")], [200, "audio/mpeg"]);
  assert.deepEqual(new Uint8Array(await dl.arrayBuffer()), FRAMES);
  assert.equal((await r.upload("Asha", TAGGED, "again.mp3")).data.error, TODAY);
  // Ravi never saves it: it goes when its message lifetime ends, as any file
  r.room().expire(T0 + 24 * HOUR + 1);
  assert.deepEqual(r.trash(), [file_id]);
  assert.equal((await r.download("Ravi", file_id, T0 + 24 * HOUR + 2)).status, 404);
});

test("an MP3 sent to one named member reaches only them", async () => {
  const r = await newRoom();
  const { file_id } = (await r.upload("Asha", TAGGED, "jingle.mp3")).data;
  assert.equal((await r.send("Asha", { text: "for you", file_id, to: ["Ravi"] })).status, 201);
  assert.equal((await r.download("Meera", file_id)).status, 404);
  assert.equal((await r.download("Asha", file_id)).status, 404, "the sender doesn't download their own file");
  assert.equal((await r.download("Ravi", file_id)).status, 200);
});

test("the same MP3 uploaded twice is two files; a file goes with one message only", async () => {
  const r = await newRoom();
  const a = (await r.upload("Asha", TAGGED, "jingle.mp3")).data.file_id;
  const b = (await r.upload("Asha", TAGGED, "jingle.mp3")).data.file_id;
  assert.notEqual(a, b);
  assert.deepEqual(r.store.get(a), r.store.get(b));
  assert.equal((await r.send("Asha", { text: "one", file_id: a })).status, 201);
  assert.equal((await r.send("Asha", { text: "two", file_id: a })).status, 400);
  assert.equal((await r.send("Asha", { text: "two", file_id: b })).status, 201);
});

test("an MP3 uploaded and never sent is deleted after an hour, as any upload", async () => {
  const r = await newRoom();
  const { file_id } = (await r.upload("Asha", TAGGED, "jingle.mp3")).data;
  r.room().expire(T0 + HOUR - 1);
  assert.deepEqual(r.trash(), []);
  r.room().expire(T0 + HOUR + 1);
  assert.deepEqual(r.trash(), [file_id]);
});

test("a room that records keeps an MP3's name and size, never its contents", async () => {
  const r = await newRoom(roomFeatures("audio,recording"));
  assert.equal((await r.call("manage", "Asha", { action: "start_recording", human: true })).status, 201);
  assert.equal((await r.call("member", "Asha", { action: "agree_recording", human: true })).status, 200);
  const { file_id } = (await r.upload("Asha", TAGGED, "jingle.mp3")).data;
  assert.equal((await r.send("Asha", { text: "the jingle", file_id })).data.recorded, true);
  const rows = r.d.prepare("SELECT body FROM outbox ORDER BY n").all() as { body: string }[];
  const entry = rows.at(-1)!.body;
  assert.match(entry, /```text\nthe jingle\n```\n\nFile: ` jingle\.mp3 ` \(5 KB\)\n*$/);
  assert.ok(!entry.includes("Get it with"), "the entry is the name and size, not the message's file line");
  assert.ok(entry.length < 400, "no audio in it");
});
