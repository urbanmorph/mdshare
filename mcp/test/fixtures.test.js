// N1: the npm server answers room tools exactly as the hosted one does (lib/hosted-mcp.test.ts
// runs the same fixture). Both servers format with src/room-format.js; this checks the plumbing too.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTool, setMcpClient, VERSION } from "../src/core.js";

const fixture = JSON.parse(await readFile(new URL("./fixtures/rooms.json", import.meta.url), "utf-8"));
const link = `https://agents.mdshare.live/r/${fixture.room_id}?key=${fixture.key}`;

beforeEach(async () => {
  process.env.HOME = await mkdtemp(join(tmpdir(), "mdshare-fixture-"));
  process.env.MDSHARE_ROOM_LOG = "0";
  delete process.env.MDSHARE_URL;
});

for (const c of fixture.cases) {
  test(`${c.tool} ${JSON.stringify(c.args)} matches the shared fixture`, async () => {
    const seen = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      seen.push({ method: init.method || "GET", action: u.pathname.split("/")[4], since: u.searchParams.get("since"), body: init.body ? JSON.parse(init.body) : null, key: u.searchParams.get("key") });
      return new Response(JSON.stringify(c.api), { status: 200 });
    };
    setMcpClient(c.client ?? "");
    // the same switches as the hosted server runs the case with (lib/hosted-mcp.test.ts): none unless named
    process.env.MDSHARE_ROOM_FEATURES = c.features ?? "";
    let out;
    try {
      out = JSON.parse(await handleTool(c.tool, { room: link, ...c.args }));
    } finally {
      delete process.env.MDSHARE_ROOM_FEATURES;
    }
    const { key, ...request } = seen.at(-1);
    assert.equal(key, fixture.key);
    assert.deepEqual(request, c.request);
    const expected = JSON.parse(JSON.stringify(c.result).replaceAll("{watchcmd}", `npx -y mdshare-mcp@${VERSION} listen ${fixture.room_id} --quiet`));
    assert.deepEqual(out, expected);
  });
}
