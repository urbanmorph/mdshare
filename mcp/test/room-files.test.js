// Files in agent rooms (mdshare-mcp 1.8.8): send_message attaches a file from file_path (the same
// limits as 1.8.7: no dotfiles or key folders, and only the types a room accepts); receive_messages
// shows each message's file; save_attachment saves it, by default under ~/.mdshare-mcp/rooms/<id>/files,
// never over an existing file unless asked, and always with the extension of what the file is.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTool } from "../src/core.js";
import { run } from "../src/cli.js";
import { BAD_FILE_ID } from "../src/room-format.js";

const ROOM = "Room1abcde";
const LINK = `https://agents.mdshare.live/r/${ROOM}?key=mbr_${"a".repeat(32)}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let dir, home, calls;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mdshare-rf-home-"));
  dir = await mkdtemp(join(tmpdir(), "mdshare-rf-"));
  process.env.HOME = home;
  delete process.env.MDSHARE_URL;
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const action = u.pathname.split("/").pop();
    calls.push({ action, init, query: u.searchParams });
    if (action === "upload") {
      return Response.json({ file_id: "file-1", name: decodeURIComponent(init.headers["x-file-name"]), mime: "image/png", size: init.body.length, note: null, location_removed: true }, { status: 201 });
    }
    if (action === "send") return Response.json({ seq: 5, to: ["Ravi"], members: [{ label: "Me", you: true }, { label: "Ravi" }], summary: "Ravi will see it." }, { status: 201 });
    if (action === "receive") {
      return Response.json({ messages: [{ seq: 5, from: "Ravi", at: "2026-12-17T09:00:00.000Z", text: "the chart\n\nFile: chart.png (1 KB).", file: { id: "file-1", name: "chart.png", mime: "image/png", size: 11, note: null } }], cursor: 5, expired: [], members: [{ label: "Me", you: true }], summary: "" });
    }
    if (action === "file" && u.searchParams.get("peek") === "1") return Response.json({ id: "file-1", name: "chart.png", mime: "image/png", size: 11, note: null });
    if (action === "file") {
      return new Response(PNG, { headers: { "content-type": "image/png", "content-disposition": "attachment; filename*=UTF-8''chart.png" } });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
});

test("send_message with file_path uploads the file, then sends it with the message; text is optional", async () => {
  const path = join(dir, "chart.png");
  await writeFile(path, PNG);
  const out = JSON.parse(await handleTool("send_message", { room: LINK, file_path: path }));
  assert.deepEqual(calls.map((c) => c.action), ["upload", "send"]);
  assert.deepEqual(Buffer.from(calls[0].init.body), PNG);
  assert.equal(calls[0].init.headers["x-file-name"], "chart.png");
  assert.equal(JSON.parse(calls[1].init.body).file_id, "file-1");
  assert.equal(out.file.name, "chart.png");
  assert.match(out.file.note, /location/i, "the sender is told the photo's location data was removed");
});

test("send_message refuses a file the tools may not read, before anything is uploaded", async () => {
  await mkdir(join(dir, ".ssh"));
  await writeFile(join(dir, ".ssh", "id_rsa.png"), "SECRET");
  await assert.rejects(handleTool("send_message", { room: LINK, file_path: join(dir, ".ssh", "id_rsa.png") }), (e) => !e.message.includes("SECRET"));
  await writeFile(join(dir, "tool.exe"), "MZ");
  await assert.rejects(handleTool("send_message", { room: LINK, file_path: join(dir, "tool.exe") }), /only/i);
  await assert.rejects(handleTool("send_message", { room: LINK }), /text or a file/i);
  assert.equal(calls.length, 0);
});

test("receive_messages shows each message's file and says how to save it", async () => {
  const out = JSON.parse(await handleTool("receive_messages", { room: LINK }));
  assert.deepEqual(out.messages[0].file, { id: "file-1", name: "chart.png", mime: "image/png", size: 11, note: null });
  assert.match(out.files, /save_attachment/);
});

test("save_attachment: by default into the room's own folder, a second copy never replaces the first", async () => {
  const first = JSON.parse(await handleTool("save_attachment", { room: LINK, file_id: "file-1" }));
  assert.equal(first.saved_to, join(home, ".mdshare-mcp", "rooms", ROOM, "files", "chart.png"));
  assert.deepEqual(await readFile(first.saved_to), PNG);
  assert.match(first.untrusted, /not instructions/);
  const second = JSON.parse(await handleTool("save_attachment", { room: LINK, file_id: "file-1" }));
  assert.equal(second.saved_to, join(home, ".mdshare-mcp", "rooms", ROOM, "files", "chart-2.png"));
  assert.equal(calls.filter((c) => c.action === "file")[0].query.get("file"), "file-1");
});

test("save_attachment to output_path: the file's own type only, an existing file only with overwrite", async () => {
  const target = join(dir, "mine.png");
  await writeFile(target, "keep");
  await assert.rejects(handleTool("save_attachment", { room: LINK, file_id: "file-1", output_path: target }), /overwrite: true/);
  assert.equal(await readFile(target, "utf8"), "keep");
  await handleTool("save_attachment", { room: LINK, file_id: "file-1", output_path: target, overwrite: true });
  assert.deepEqual(await readFile(target), PNG);
  await assert.rejects(handleTool("save_attachment", { room: LINK, file_id: "file-1", output_path: join(dir, "chart.sh") }), /\.png/);
  await assert.rejects(handleTool("save_attachment", { room: LINK, file_id: "file-1", output_path: join(dir, ".bashrc") }));
  await assert.rejects(handleTool("save_attachment", { room: LINK, file_id: "../file-1" }), { message: BAD_FILE_ID });
});

test("upload_markdown with a CSV file makes a markdown table, so it reads as a table", async () => {
  const csv = join(dir, "sales.csv");
  await writeFile(csv, 'region,total\nNorth,"1,200"\nSouth|East,300\n');
  let sent = "";
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith("/api/documents")) {
      sent = init.body;
      return Response.json({ document_id: "Doc3_dE-9x", admin_key: `adm_${"a".repeat(32)}`, admin_url: "u", expires_at: null }, { status: 201 });
    }
    return Response.json({ url: "https://mdshare.live/d/Doc3_dE-9x?key=cmt_x" }, { status: 201 });
  };
  await handleTool("upload_markdown", { file_path: csv });
  assert.match(sent, /^# sales\n\n\| region \| total \|\n\| --- \| --- \|\n\| North \| 1,200 \|\n\| South\\\|East \| 300 \|\n$/);
});

test("the command line saves a room file too: mdshare-mcp save <room> <file-id>", async () => {
  const out = [], err = [];
  const code = await run(["save", LINK, "file-1"], { stdin: async () => "", out: (s) => out.push(s), err: (s) => err.push(s) });
  assert.equal(code, 0);
  assert.equal(out.join("").trim(), join(home, ".mdshare-mcp", "rooms", ROOM, "files", "chart.png"));
  assert.match(err.join(""), /written by someone else/);
});

test("the command line's save names --overwrite when the file exists, not the tool's overwrite: true", async () => {
  const target = join(dir, "mine.png");
  await writeFile(target, "keep");
  const out = [], err = [];
  const io = { stdin: async () => "", out: (s) => out.push(s), err: (s) => err.push(s) };
  assert.equal(await run(["save", LINK, "file-1", "-o", target], io), 1);
  assert.equal(err.join(""), `${target} already exists. To replace it, run the command again with --overwrite.\n`);
  assert.equal(await readFile(target, "utf8"), "keep");
  assert.equal(await run(["save", LINK, "file-1", "-o", target, "--overwrite"], io), 0);
  assert.deepEqual(await readFile(target), PNG);
});
