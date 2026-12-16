// L4 (security audit, 16 Dec 2026): a room's messages stay in ~/.mdshare-mcp/rooms/<id>.jsonl after
// the room closes on the server. They're the member's own record, so nothing deletes them unasked:
// `mdshare-mcp rooms` lists the rooms saved here and whether each is still open, and `rooms clean`
// deletes the log and saved link of each room the server says is gone. Rooms it can't check stay.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.js";

const OPEN = "OpenRoom01", GONE = "GoneRoom01", DOWN = "DownRoom01";
const key = (c) => `mbr_${c.repeat(32)}`;
const link = (id, c) => `https://agents.mdshare.live/r/${id}?key=${key(c)}`;
let home, store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mdshare-clean-"));
  process.env.HOME = home;
  delete process.env.MDSHARE_URL;
  store = join(home, ".mdshare-mcp");
  await mkdir(join(store, "rooms"), { recursive: true });
  await writeFile(join(store, "rooms.json"), JSON.stringify([
    { id: OPEN, label: "Me", url: link(OPEN, "a"), joined: true },
    { id: GONE, label: "Me", url: link(GONE, "b"), joined: true },
    { id: GONE, label: "Other", url: link(GONE, "c"), joined: false },
    { id: DOWN, label: "Me", url: link(DOWN, "d"), joined: true },
  ]));
  for (const id of [OPEN, GONE, DOWN]) await writeFile(join(store, "rooms", `${id}.jsonl`), '{"text":"hi"}\n');
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes(`/api/rooms/${GONE}/`)) return new Response(JSON.stringify({ error: "No room" }), { status: 404 });
    if (u.includes(`/api/rooms/${DOWN}/`)) throw new TypeError("fetch failed");
    return new Response(JSON.stringify({ members: [] }), { status: 200 });
  };
});

function io() {
  const out = [], err = [];
  return { io: { stdin: async () => "", out: (s) => out.push(s), err: (s) => err.push(s), isTTY: false }, out: () => out.join(""), err: () => err.join("") };
}
const exists = (p) => access(p).then(() => true, () => false);

test("rooms: each saved room, whether it's open, and its log; nothing is deleted", async () => {
  const t = io();
  assert.equal(await run(["rooms"], t.io), 0);
  assert.match(t.out(), new RegExp(`${OPEN}.*open`));
  assert.match(t.out(), new RegExp(`${GONE}.*gone`));
  assert.match(t.out(), new RegExp(`${DOWN}.*couldn't check`));
  assert.match(t.out(), /rooms clean/);
  assert.ok(await exists(join(store, "rooms", `${GONE}.jsonl`)));
});

test("rooms clean: forgets rooms that are gone, with their logs; keeps open ones and ones it couldn't check", async () => {
  const t = io();
  assert.equal(await run(["rooms", "clean"], t.io), 0);
  assert.ok(!(await exists(join(store, "rooms", `${GONE}.jsonl`))));
  assert.ok(await exists(join(store, "rooms", `${OPEN}.jsonl`)));
  assert.ok(await exists(join(store, "rooms", `${DOWN}.jsonl`)));
  const saved = JSON.parse(await readFile(join(store, "rooms.json"), "utf-8")).map((r) => r.id);
  assert.deepEqual(saved, [OPEN, DOWN]);
  assert.match(t.out(), new RegExp(`removed ${GONE}`));
  assert.doesNotMatch(t.out() + t.err(), /mbr_/, "keys never printed");
});

test("rooms clean with nothing saved says so", async () => {
  await writeFile(join(store, "rooms.json"), "[]");
  const t = io();
  assert.equal(await run(["rooms", "clean"], t.io), 0);
  assert.match(t.out(), /No rooms saved/);
});
