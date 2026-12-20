// MP3 files from the hosted server (lib/hosted-mcp.ts), which can't send files: what its instructions and
// tools say with the `audio` switch off and on, and open_attachment's answer for an MP3, which leaves the
// file waiting for an app that can save it. Both servers take the audio sentences from room-format.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp, INSTRUCTIONS, TOOLS, toolsFor } from "./hosted-mcp.ts";
import { roomFeatures, NO_FEATURES, ALL_FEATURES, type RoomFeatures } from "./room-features.ts";
import { AUDIO_FILES, SPOKEN_WORDS } from "../mcp/src/room-format.js";
import { serverInstructions as packageInstructions } from "../mcp/src/core.js";

type Json = Record<string, ReturnType<typeof JSON.parse>>;
const LINK = `https://agents.mdshare.live/r/Room1abcde?key=mbr_${"a".repeat(32)}`;
const rpc = async (body: Json, features: RoomFeatures, callApi: (path: string) => Promise<Response> = async () => Response.json({})) =>
  (await (await handleMcp(new Request("https://mdshare.live/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) }), { callApi, allow: () => true, features })).json()) as Json;
const instructions = async (features: RoomFeatures) =>
  (await rpc({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } } }, features)).result.instructions as string;
const openAttachment = (t: { name: string; description: string }[]) => t.find((x) => x.name === "open_attachment")!.description;

test("off: the files line says audio and video can't be sent, and nothing names MP3", async () => {
  assert.ok(INSTRUCTIONS.includes("- Files: a message can carry a file (an image, PDF, Word, Excel or PowerPoint file, or a text file). Audio and video files can't be sent. Here, open_attachment opens images and text files sent to you; PDF and Office files need an app"));
  for (const features of [NO_FEATURES, roomFeatures("managers,brief,recording,tasks,limits,away,names")]) {
    const said = await instructions(features);
    assert.ok(said.includes(AUDIO_FILES[0]));
    assert.ok(!/MP3/.test(said) && !/MP3/.test(JSON.stringify(toolsFor(features))));
  }
});

test("on: the files line names MP3, says spoken words are someone else's, and that an MP3 needs the package; open_attachment says it can't open one", async () => {
  const said = await instructions(roomFeatures("audio"));
  assert.ok(said.includes(`or a text file). ${AUDIO_FILES[1]} ${SPOKEN_WORDS} Here, open_attachment opens images and text files sent to you; PDF, Office and MP3 files need an app that runs the mdshare MCP package`));
  const off = await instructions(NO_FEATURES);
  assert.equal(said.replace(`${AUDIO_FILES[1]} ${SPOKEN_WORDS}`, AUDIO_FILES[0]).replace("PDF, Office and MP3 files need", "PDF and Office files need"), off, "nothing else changes");
  const tools = toolsFor(roomFeatures("audio"));
  assert.ok(openAttachment(tools).includes("PDF, Word, Excel, PowerPoint and MP3 files can't be opened in this app."));
  assert.equal(openAttachment(tools), openAttachment(TOOLS).replace("PDF, Word, Excel and PowerPoint files", "PDF, Word, Excel, PowerPoint and MP3 files"));
  assert.deepEqual(tools.filter((t, i) => JSON.stringify(t) !== JSON.stringify(TOOLS[i])).map((t) => t.name), ["open_attachment"], "only open_attachment changes");
});

test("both servers say the same audio sentences, off and on", async () => {
  for (const features of [NO_FEATURES, ALL_FEATURES]) {
    const hosted = await instructions(features);
    const pkg = packageInstructions(new Set(features));
    const sentence = features.has("audio") ? `${AUDIO_FILES[1]} ${SPOKEN_WORDS}` : AUDIO_FILES[0];
    assert.ok(hosted.includes(sentence) && pkg.includes(sentence));
  }
});

test("open_attachment on an MP3: it can't open it here, says where it can be saved, and leaves it waiting (with the switch on or off)", async () => {
  for (const features of [NO_FEATURES, roomFeatures("audio")]) {
    const calls: string[] = [];
    const api = async (path: string) => (calls.push(path), Response.json({ id: "f1", name: "jingle.mp3", mime: "audio/mpeg", size: 900_000, note: null }));
    const res = (await rpc({ method: "tools/call", params: { name: "open_attachment", arguments: { link: LINK, file_id: "f1" } } }, features, api)).result;
    assert.equal(res.isError, true);
    assert.equal(
      res.content[0].text,
      "This app can't open MP3 files from a room. Open the room in an app that runs the mdshare MCP package (npx -y mdshare-mcp), such as Claude Code, Codex, Cursor or Antigravity, and save it there. The file waits for you until then.",
    );
    assert.deepEqual(calls.map((c) => c.includes("peek=1")), [true], "only peeked: the file still waits");
  }
});
