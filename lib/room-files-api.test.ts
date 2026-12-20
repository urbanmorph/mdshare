import { test } from "node:test";
import assert from "node:assert/strict";
import { Room } from "./room.ts";
import { roomRequest, type Effects } from "./room-api.ts";
import { hashToken } from "./tokens.ts";
import { sqlite } from "./test-room-sql.ts";
import { DatabaseSync } from "node:sqlite";

// Files through the room's HTTP handler (lib/room-api.ts): upload (checked by lib/room-files.ts,
// stored through effects.putFile), send with file_id, download by each recipient with the headers
// that keep a browser from opening it, then deleted from storage an hour after everyone has it.

const T0 = Date.UTC(2026, 11, 17, 9);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
let n = 0;

async function setup() {
  const store = new Map<string, { bytes: Uint8Array; mime: string }>();
  const deleted: string[] = [];
  const effects: Effects = {
    delivered() {},
    removed() {},
    closed: async () => {},
    putFile: async (id, bytes, mime) => void store.set(id, { bytes, mime }),
    getFile: async (id) => (store.get(id)?.bytes ?? null) as BodyInit | null,
  };
  const room = new Room(sqlite());
  const id = `f${++n}`;
  const members = await Promise.all(["mbr_host", "mbr_ravi"].map(async (k, i) => ({ label: ["Sathya", "Ravi"][i], key_hash: await hashToken(k) })));
  await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 3_600_000, members }) }), T0);
  const call = (action: string, key: string, init: { body?: Uint8Array | string; query?: string; headers?: Record<string, string> } = {}) =>
    roomRequest(room, id, new Request(`https://room/${action}${init.query ?? ""}`, { method: init.body === undefined ? "GET" : "POST", headers: { "x-room-key": key, ...init.headers }, body: typeof init.body === "string" || init.body === undefined ? init.body : new Blob([init.body as BlobPart]) }), T0, effects);
  const trash = () => {
    const t = room.takeTrash();
    for (const f of t) {
      store.delete(f);
      deleted.push(f);
    }
    return t;
  };
  return { room, call, store, trash, deleted };
}
const upload = (call: Awaited<ReturnType<typeof setup>>["call"], bytes: Uint8Array, name: string) =>
  call("upload", "mbr_host", { body: bytes, headers: { "x-file-name": encodeURIComponent(name) } });

test("upload, send, download: the file arrives with its name and type; an hour after everyone saved it, it's deleted", async () => {
  const { room, call, store, trash } = await setup();
  const up = await upload(call, PNG, "screen shot.png");
  assert.equal(up.status, 201);
  const f = (await up.json()) as { file_id: string; name: string; size: number; mime: string };
  assert.equal(f.name, "screen shot.png");
  assert.equal(f.mime, "image/png");
  assert.ok(store.has(f.file_id));
  const sent = await call("send", "mbr_host", { body: JSON.stringify({ text: "the bug", file_id: f.file_id }) });
  assert.equal(sent.status, 201);
  const got = (await (await call("receive", "mbr_ravi")).json()) as { messages: { text: string; file?: { id: string; name: string } }[] };
  assert.equal(got.messages[0].file?.id, f.file_id);
  const dl = await call("file", "mbr_ravi", { query: `?file=${f.file_id}` });
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-type"), "image/png");
  assert.match(dl.headers.get("content-disposition") ?? "", /^attachment; filename\*=UTF-8''screen%20shot\.png$/);
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  assert.match(dl.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.deepEqual(new Uint8Array(await dl.arrayBuffer()), PNG);
  assert.deepEqual(trash(), [], "saved by everyone it was sent to: kept an hour for a second try");
  assert.equal((await call("file", "mbr_ravi", { query: `?file=${f.file_id}` })).status, 200, "a second download works");
  room.expire(T0 + 3_600_000);
  assert.deepEqual(trash(), [f.file_id], "an hour later, deleted");
  assert.equal((await call("file", "mbr_ravi", { query: `?file=${f.file_id}` })).status, 404, "then it's gone");
});

test("refused types never reach storage, and the summary counts why", async () => {
  const { room, call, store } = await setup();
  const res = await upload(call, new TextEncoder().encode("MZ-program"), "setup.exe");
  assert.equal(res.status, 415);
  assert.match(((await res.json()) as { error: string }).error, /Programs/);
  assert.equal(store.size, 0);
  assert.deepEqual(room.summary(T0, null).files.refused, { program: 1 });
});

test("a recipient only: the sender, or a stranger's key, can't download", async () => {
  const { call } = await setup();
  const f = (await (await upload(call, PNG, "a.png")).json()) as { file_id: string };
  await call("send", "mbr_host", { body: JSON.stringify({ text: "x", file_id: f.file_id }) });
  assert.equal((await call("file", "mbr_host", { query: `?file=${f.file_id}` })).status, 404);
  assert.equal((await call("file", "mbr_nobody", { query: `?file=${f.file_id}` })).status, 404);
});

test("a file name that isn't encoded, or is missing, still gets a safe name", async () => {
  const { call } = await setup();
  const a = (await (await call("upload", "mbr_host", { body: PNG })).json()) as { name: string };
  assert.equal(a.name, "file.png");
  const b = (await (await call("upload", "mbr_host", { body: PNG, headers: { "x-file-name": "%E0%A4%A" } })).json()) as { name: string };
  assert.match(b.name, /\.png$/);
});

test("if storage fails, nothing is recorded", async () => {
  const { room, call } = await setup();
  const failing: Effects = { delivered() {}, removed() {}, closed: async () => {}, putFile: async () => { throw new Error("R2 down"); } };
  const res = await roomRequest(room, room.roomId(), new Request("https://room/upload", { method: "POST", headers: { "x-room-key": "mbr_host", "x-file-name": "a.png" }, body: new Blob([PNG as BlobPart]) }), T0, failing);
  assert.equal(res.status, 503);
  assert.deepEqual(room.allFileIds(), []);
  void call;
});

test("peek: what a file is, without counting it as saved", async () => {
  const { call, trash } = await setup();
  const f = (await (await upload(call, PNG, "a.png")).json()) as { file_id: string };
  await call("send", "mbr_host", { body: JSON.stringify({ text: "x", file_id: f.file_id }) });
  const peek = (await (await call("file", "mbr_ravi", { query: `?file=${f.file_id}&peek=1` })).json()) as { mime: string; name: string };
  assert.deepEqual([peek.mime, peek.name], ["image/png", "a.png"]);
  assert.deepEqual(trash(), []);
  assert.equal((await call("file", "mbr_ravi", { query: `?file=${f.file_id}` })).status, 200, "still there to download");
});

// Storing the bytes is a wait: the room can close, or the member be removed, while it runs.
test("an upload whose room closed, or whose member was removed, while the bytes were stored: 404, nothing recorded", async () => {
  for (const what of ["closed", "removed"] as const) {
    const d = new DatabaseSync(":memory:");
    const room = new Room(sqlite(d));
    const id = `gone${what}`;
    const members = await Promise.all(["mbr_host", "mbr_ravi"].map(async (k, i) => ({ label: ["Sathya", "Ravi"][i], key_hash: await hashToken(k) })));
    const effects: Effects = {
      delivered() {},
      removed() {},
      closed: async () => {
        for (const t of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) d.exec(`DROP TABLE ${t.name}`);
      },
      putFile: async () => {
        // meanwhile, another request
        const body = what === "closed" ? { action: "close_room" } : { action: "remove_member", label: "Ravi" };
        const res = await roomRequest(room, id, new Request("https://room/manage", { method: "POST", headers: { "x-room-key": "mbr_host" }, body: JSON.stringify(body) }), T0, effects);
        assert.equal(res.status, 200);
      },
    };
    await roomRequest(room, id, new Request("https://room/create", { method: "POST", body: JSON.stringify({ room_id: id, ttl_ms: 3_600_000, members }) }), T0, effects);
    const res = await roomRequest(room, id, new Request("https://room/upload", { method: "POST", headers: { "x-room-key": "mbr_ravi", "x-file-name": "a.png" }, body: new Blob([PNG as BlobPart]) }), T0, effects);
    assert.equal(res.status, 404, what);
    if (what === "removed") assert.deepEqual(room.allFileIds(), []);
  }
});
