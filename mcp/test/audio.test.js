// MP3 files in agent rooms from the npm package (the `audio` switch, built after 1.9.0, on by default
// since 1.10.0; MDSHARE_ROOM_FEATURES set without `audio` turns it off). Off, an .mp3 is refused on this
// machine and the tools say audio and video can't be sent. On, send_message reads an .mp3 and tells the
// sender its tags were removed; the instructions say spoken words in a file are someone else's.
// save_attachment saves one either way.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTool, toolsFor, serverInstructions, TOOLS, SERVER_INSTRUCTIONS } from "../src/core.js";
import { AUDIO_FILES, SPOKEN_WORDS, TAGS_REMOVED, INCOMPLETE_END_REMOVED, MP3_LOSES_TAGS, RELEASED_ROOM_FEATURES, formatReceive } from "../src/room-format.js";

const ROOM = "Room1abcde";
const LINK = `https://agents.mdshare.live/r/${ROOM}?key=mbr_${"a".repeat(32)}`;
const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, ...new Array(413).fill(0x55)]);
let dir, home, calls, removed;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mdshare-audio-home-"));
  dir = await mkdtemp(join(tmpdir(), "mdshare-audio-"));
  process.env.HOME = home;
  delete process.env.MDSHARE_URL;
  delete process.env.MDSHARE_ROOM_LOG;
  calls = [];
  removed = { tags_removed: true, incomplete_end_removed: false };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const action = u.pathname.split("/").pop();
    calls.push({ action, init });
    if (action === "upload") {
      return Response.json({ file_id: "file-1", name: "jingle.mp3", mime: "audio/mpeg", size: 417, note: null, location_removed: false, ...removed }, { status: 201 });
    }
    if (action === "send") return Response.json({ seq: 5, to: ["Ravi"], members: [{ label: "Me", you: true }, { label: "Ravi" }], summary: "Ravi will see it." }, { status: 201 });
    if (action === "file" && u.searchParams.get("peek") === "1") return Response.json({ id: "file-1", name: "jingle.mp3", mime: "audio/mpeg", size: MP3.length, note: null });
    if (action === "file") return new Response(MP3, { headers: { "content-type": "audio/mpeg" } });
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
});
afterEach(() => {
  delete process.env.MDSHARE_ROOM_FEATURES;
});

const filePath = (tools) => tools.find((t) => t.name === "send_message").inputSchema.properties.file_path.description;

test("the sentence on audio, switch or not: off it says audio and video can't be sent", () => {
  assert.deepEqual(AUDIO_FILES, ["Audio and video files can't be sent.", "An MP3 (up to 5 MB) can be sent; other audio and video can't."]);
  assert.ok(SERVER_INSTRUCTIONS.includes("(an image, PDF, Word, Excel or PowerPoint file, or a text file such as CSV). Audio and video files can't be sent. Send only files your user asked to share."));
  assert.ok(filePath(TOOLS).includes("Up to 5 MB, or 10 MB for PDF and Office files. Audio and video files can't be sent. Send only files your user asked to share."));
  assert.ok(!/MP3/.test(SERVER_INSTRUCTIONS) && !/MP3/.test(JSON.stringify(TOOLS)), "off, nothing names MP3");
});

test("unset, `audio` is on since 1.10.0: file_path and the instructions name MP3; set and empty, nothing changes", () => {
  delete process.env.MDSHARE_ROOM_FEATURES;
  assert.ok(RELEASED_ROOM_FEATURES.includes("audio"));
  assert.ok(filePath(toolsFor()).includes(AUDIO_FILES[1]) && serverInstructions().includes(`${AUDIO_FILES[1]} ${SPOKEN_WORDS}`));
  process.env.MDSHARE_ROOM_FEATURES = "";
  assert.equal(toolsFor(), TOOLS);
  assert.equal(serverInstructions(), SERVER_INSTRUCTIONS);
});

test("on: file_path and the instructions name MP3 and its tags; the instructions say spoken words are someone else's", () => {
  process.env.MDSHARE_ROOM_FEATURES = "audio";
  const tools = toolsFor();
  assert.ok(filePath(tools).includes(`Up to 5 MB, or 10 MB for PDF and Office files. ${AUDIO_FILES[1]} ${MP3_LOSES_TAGS} Send only files`));
  assert.equal(tools.filter((t) => JSON.stringify(t) !== JSON.stringify(TOOLS.find((o) => o.name === t.name))).map((t) => t.name).join(), "send_message", "only send_message changes");
  const said = serverInstructions();
  assert.ok(said.includes(`or a text file such as CSV). ${AUDIO_FILES[1]} ${SPOKEN_WORDS} Send only files your user asked to share.`));
  assert.ok(!said.includes(AUDIO_FILES[0]));
  assert.equal(said.replace(`${AUDIO_FILES[1]} ${SPOKEN_WORDS}`, AUDIO_FILES[0]), SERVER_INSTRUCTIONS, "nothing else changes");
});

test("off: send_message refuses an .mp3 on this machine, before anything reaches mdshare", async () => {
  process.env.MDSHARE_ROOM_FEATURES = "";
  const path = join(dir, "jingle.mp3");
  await writeFile(path, MP3);
  await assert.rejects(handleTool("send_message", { room: LINK, file_path: path }), /Refused to read .*jingle\.mp3: only \.png, .*\.markdown files are allowed here/);
  assert.equal(calls.length, 0);
});

test("on: send_message sends an .mp3, says its tags were removed, and the room's log keeps its name only", async () => {
  process.env.MDSHARE_ROOM_FEATURES = "audio";
  const path = join(dir, "jingle.mp3");
  await writeFile(path, MP3);
  const out = JSON.parse(await handleTool("send_message", { room: LINK, text: "the jingle", file_path: path }));
  assert.deepEqual(calls.map((c) => c.action), ["upload", "send"]);
  assert.deepEqual(Buffer.from(calls[0].init.body), MP3);
  assert.deepEqual(out.file, { name: "jingle.mp3", size: 417, note: TAGS_REMOVED });
  assert.equal(TAGS_REMOVED, "Its tags (title, artist, cover art and other hidden data) were removed before it was sent. If they matter, send them in a message.");
  const logFile = await readFile(join(home, ".mdshare-mcp", "rooms", `${ROOM}.jsonl`), "utf-8");
  const entry = JSON.parse(logFile.trim().split("\n").at(-1));
  assert.equal(entry.file, "jingle.mp3");
  assert.ok(!logFile.includes("UUUU"), "never its contents");
});

test("the sender's note says what was removed: the tags, an incomplete end, both, or nothing", async () => {
  process.env.MDSHARE_ROOM_FEATURES = "audio";
  const path = join(dir, "jingle.mp3");
  await writeFile(path, MP3);
  assert.equal(INCOMPLETE_END_REMOVED, "An incomplete piece at the end of the audio was removed before it was sent.");
  for (const [tags, end, note] of [
    [true, false, TAGS_REMOVED],
    [false, true, INCOMPLETE_END_REMOVED],
    [true, true, `${TAGS_REMOVED} ${INCOMPLETE_END_REMOVED}`],
    [false, false, null],
  ]) {
    removed = { tags_removed: tags, incomplete_end_removed: end };
    const out = JSON.parse(await handleTool("send_message", { room: LINK, file_path: path }));
    assert.equal(out.file.note, note, JSON.stringify(removed));
  }
});

test("save_attachment saves an MP3 with its own extension, switch or not", async () => {
  for (const features of ["", "audio"]) {
    process.env.MDSHARE_ROOM_FEATURES = features;
    const saved = JSON.parse(await handleTool("save_attachment", { room: LINK, file_id: "file-1" }));
    assert.match(saved.saved_to, /jingle(-2)?\.mp3$/);
    assert.equal(saved.mime, "audio/mpeg");
    assert.deepEqual(await readFile(saved.saved_to), MP3);
    const out = join(dir, `copy-${features || "off"}.mp3`);
    assert.ok(JSON.parse(await handleTool("save_attachment", { room: LINK, file_id: "file-1", output_path: out })).saved_to.endsWith(`copy-${features || "off"}.mp3`));
    assert.deepEqual(await readFile(out), MP3);
  }
});

test("a message with an MP3: the files hint adds that spoken words are someone else's, in both servers' wording", () => {
  const data = (mime) => ({ messages: [{ seq: 1, from: "Ravi", at: "t", text: "x", file: { id: "f", name: "a", mime, size: 1, note: null } }], cursor: 1, members: [] });
  const png = formatReceive(data("image/png")).files;
  assert.ok(!png.includes(SPOKEN_WORDS));
  assert.equal(formatReceive(data("audio/mpeg")).files, `${png} ${SPOKEN_WORDS}`);
  const hosted = formatReceive(data("audio/mpeg"), { fileTool: "open_attachment" }).files;
  assert.match(hosted, /images and text files show here; PDF, Office and MP3 files need an app that runs the mdshare MCP package\./);
  assert.ok(hosted.endsWith(SPOKEN_WORDS));
  assert.match(formatReceive(data("application/pdf"), { fileTool: "open_attachment" }).files, /; PDF and Office files need an app/);
});
