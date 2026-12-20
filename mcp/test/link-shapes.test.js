// What each of the package's room and document link checks accepts and refuses, at the edges: a room or
// document id is 6 to 32 of A-Z a-z 0-9 _ -, and a key 16 to 64 of them after its prefix. The checks
// share these shapes (room-format.js); they stay separate parsers, because they accept different things.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, utimes, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRoomLink, handleTool, cleanupRooms } from "../src/core.js";
import { listenCommand } from "../src/room-format.js";
import { run } from "../src/cli.js";

const id = (n) => "aZ0_-".repeat(7).slice(0, n);
const key = (n) => `mbr_${"k".repeat(n)}`;
const roomLink = (i, k) => `https://agents.mdshare.live/r/${i}?key=${k}`;
const DAY = 86400_000;

let home;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mdshare-shapes-"));
  process.env.HOME = home;
  delete process.env.MDSHARE_URL;
  delete process.env.MDSHARE_ROOM_LOG;
});
afterEach(() => {
  delete process.env.MDSHARE_ROOM_FEATURES;
});

test("parseRoomLink: a room id of 6 to 32 characters and a member key of 16 to 64, nothing else", () => {
  for (const [i, k] of [[id(6), key(16)], [id(32), key(64)], [id(10), key(32)]]) {
    assert.deepEqual(parseRoomLink(roomLink(i, k)), { id: i, key: k }, `accepted: ${i} ${k}`);
  }
  for (const bad of [
    roomLink(id(5), key(32)), roomLink(id(33), key(32)), roomLink("abc.def", key(32)), roomLink("abc~def", key(32)),
    roomLink(id(10), key(15)), roomLink(id(10), key(65)), roomLink(id(10), `mbr_${"k".repeat(31)}.`), roomLink(id(10), `viw_${"k".repeat(32)}`),
    `http://agents.mdshare.live/r/${id(10)}?key=${key(32)}`, `https://mdshare.live/r/${id(10)}?key=${key(32)}`,
    `https://agents.mdshare.live/r/${id(10)}/x?key=${key(32)}`, `https://agents.mdshare.live/r/${id(10)}/?key=${key(32)}`,
    `https://agents.mdshare.live/d/${id(10)}?key=${key(32)}`, `https://agents.mdshare.live/r/${id(10)}`, "not a link",
  ]) {
    assert.equal(parseRoomLink(bad), null, `refused: ${bad}`);
  }
});

test("listenCommand: a saved room id goes in as it is; only a whole, checked room link goes in the variable", () => {
  for (const i of [id(6), id(32)]) assert.equal(listenCommand(i), `npx -y mdshare-mcp listen ${i} --quiet`);
  for (const i of [id(5), id(33), "abc.def"]) assert.equal(listenCommand(i), "MDSHARE_ROOM='<your room link>' npx -y mdshare-mcp listen --quiet", i);
  for (const l of [roomLink(id(6), key(16)), roomLink(id(32), key(64))]) assert.equal(listenCommand(l), `MDSHARE_ROOM='${l}' npx -y mdshare-mcp listen --quiet`);
  for (const l of [roomLink(id(5), key(32)), roomLink(id(33), key(32)), roomLink(id(10), key(15)), roomLink(id(10), key(65)), `${roomLink(id(10), key(32))}'; rm -rf ~; '`]) {
    assert.equal(listenCommand(l), "MDSHARE_ROOM='<your room link>' npx -y mdshare-mcp listen --quiet", l);
  }
});

test("rooms log: takes a room id of 6 to 32 characters; anything else must be a saved room or a link", async () => {
  for (const i of [id(6), id(32)]) {
    const out = [];
    assert.equal(await run(["rooms", "log", i], { out: (s) => out.push(s), err() {} }), 0, i);
    assert.equal(out.join(""), `No log on this machine for room ${i}.\n`);
  }
  for (const i of [id(5), id(33), "abc.def"]) {
    assert.equal(await run(["rooms", "log", i], { out() {}, err() {} }), 2, `usage error: ${i}`);
  }
});

test("the clean-up deletes old logs and briefs only of names shaped like a room id", async () => {
  const rooms = join(home, ".mdshare-mcp", "rooms");
  await mkdir(rooms, { recursive: true });
  const now = Date.UTC(2027, 5, 1, 12);
  const gone = [`${id(6)}.jsonl`, `${id(32)}.jsonl`, `${id(6)}.brief.md`, `${id(32)}.brief.md`];
  const kept = [`${id(5)}.jsonl`, `${id(33)}.jsonl`, `${id(5)}.brief.md`, `${id(33)}.brief.md`, "abc.def.jsonl", `${id(10)}.brief.mdx`, `${id(10)}.json`, `${id(10)}xbrief.md`];
  for (const name of [...gone, ...kept]) {
    await writeFile(join(rooms, name), "x");
    await utimes(join(rooms, name), new Date(now - 200 * DAY), new Date(now - 200 * DAY));
  }
  await cleanupRooms(now);
  assert.deepEqual((await readdir(rooms)).sort(), [...kept].sort());
});

test("accept_brief reads a brief only from a view or comment link with a document id of 6 to 32 characters", async () => {
  process.env.MDSHARE_ROOM_FEATURES = "brief";
  const docKey = (p, n) => `${p}_${"c".repeat(n)}`;
  const briefUrl = (i, k) => `https://mdshare.live/d/${i}?key=${k}`;
  let url;
  globalThis.fetch = async (u) => {
    const path = new URL(u).pathname;
    if (path.startsWith("/api/d/")) return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    return new Response(JSON.stringify({ message_ttl_hours: 24, members: [{ label: "Meera", you: true }], room: { brief: { url, hash: "h", state: "ok", accepted: false } } }), { status: 200 });
  };
  const accept = async (u) => {
    url = u;
    return handleTool("accept_brief", { room: roomLink(id(10), key(32)), hash: "h", human: true }).then(() => "read", (e) => e.message);
  };
  const CANT = "The room's brief link can't be read here.";
  for (const u of [briefUrl(id(6), docKey("viw", 16)), briefUrl(id(32), docKey("cmt", 64)), `https://elsewhere.example/x/d/${id(10)}?key=${docKey("viw", 32)}`]) {
    assert.notEqual(await accept(u), CANT, `read: ${u}`);
  }
  for (const u of [briefUrl(id(5), docKey("viw", 32)), briefUrl(id(33), docKey("viw", 32)), briefUrl(id(10), docKey("viw", 15)), briefUrl(id(10), docKey("viw", 65)), briefUrl(id(10), docKey("edt", 32)), briefUrl(id(10), docKey("adm", 32)), `${briefUrl(id(10), docKey("viw", 32))}&x=1`]) {
    assert.equal(await accept(u), CANT, `refused: ${u}`);
  }
});
