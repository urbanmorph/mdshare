// The stdio server as a process, byte for byte against what it was with @modelcontextprotocol/sdk 1.32.2.
// fixtures/wire-sdk-1.32.2.json is that server's transcript of the wire cases (../test-support/wire/cases.js); this
// runs the same cases against this checkout. Every case must match it, except the ones below, each
// with its reason, and the wording changed on purpose since (REWORDED), put back as it was before the
// comparison. To record the SDK's transcript again: node test-support/wire/harness.js <checkout> <file>.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runAll, cases } from "../test-support/wire/harness.js";
import { GROUPS } from "../test-support/wire/cases.js";
import { AUDIO_FILES } from "../src/room-format.js";
import { SERVER_INSTRUCTIONS, TOOLS } from "../src/core.js";

/** Wording changed on purpose since the SDK's transcript, as [now, then]: agents had promised to send audio and failed. */
const REWORDED = [[` ${AUDIO_FILES[0]}`, ""]];

const sdk = JSON.parse(await readFile(new URL("./fixtures/wire-sdk-1.32.2.json", import.meta.url), "utf-8")).groups;
const ours = await runAll(fileURLToPath(new URL("../..", import.meta.url)), { rewrite: REWORDED });

/** Cases where only error.message differs: the SDK sent zod's long report; the code and the shape are the same. */
const MESSAGE_ONLY = new Set([
  "lifecycle / initialize version not a string",
  "lifecycle / initialize missing protocolVersion",
  "lifecycle / initialize missing clientInfo",
  "lifecycle / initialize clientInfo without version",
  "lifecycle / initialize missing capabilities",
  "lifecycle / initialize without params",
  "tools / tools/list with a cursor that is not a string",
  "tools / tools/call missing name",
  "tools / tools/call name not a string",
  "tools / tools/call arguments an array",
  "tools / tools/call arguments a string",
  "tools / tools/call arguments null",
  "tools / tools/call without params",
  "concurrency / requests in one chunk, answered without I/O",
]);

const out = (c) => c.events.filter((e) => e[0] === "out").map((e) => e[1]);
const find = (c, kind) => c.events.find((e) => e[0] === kind)?.[1];

/** Cases where the behaviour differs on purpose: what the SDK did (still in its transcript) and what this server does. */
const BEHAVIOUR = {
  // the SDK's reader refused a buffer over 10 MB and closed the connection without a word: the
  // server stayed up but deaf. A 10 MB document fits in one line now.
  "big line / a 12 MB line": (theirs, mine) => {
    assert.deepEqual(theirs.events, [["mark", "waited 5000 ms for 1 line(s)"], ["mark", "no answer to sync-2"]]);
    const [reply] = out(mine);
    const r = JSON.parse(reply);
    assert.equal(r.id, 1);
    assert.equal(r.result.isError, undefined);
    assert.match(r.result.content[0].text, /"document_id": "doc1"/);
  },
  "big line / after the big line": (theirs, mine) => {
    assert.deepEqual(theirs.events.slice(0, 1), [["mark", "no answer to sync-3"]]);
    assert.ok(find(mine, "stand-in").some((e) => e.includes('"body_bytes":12582918')), "the whole document reached mdshare");
    assert.deepEqual(find(mine, "exit"), { code: 0, signal: null, after: "under 0.5 s" });
  },
  // the SDK had no error handler on stdout: a closed stdout (EPIPE) crashed the process with a stack
  // trace and left the room connection to die with it. Now the server closes, stops the room
  // watchers (the room sees a clean close, 1000) and exits with the same code, 1.
  "stdout closes / the client closes its end of stdout, then a room message arrives": (theirs, mine) => {
    assert.deepEqual(find(theirs, "exit"), { code: 1, signal: null, after: "under 0.5 s" });
    assert.ok(find(theirs, "stderr").includes("Error: write EPIPE"));
    assert.deepEqual(find(mine, "exit"), { code: 1, signal: null, after: "under 0.5 s" });
    assert.deepEqual(find(mine, "stderr"), ["mdshare-mcp: stdout closed (EPIPE), stopping"]);
    assert.ok(find(mine, "stand-in").includes('{"ws":"client closed","code":1000}'));
  },
  "stdout closes while idle / the client closes its end of stdout, then sends a ping": (theirs, mine) => {
    assert.deepEqual(find(theirs, "exit"), { code: 1, signal: null, after: "under 0.5 s" });
    assert.deepEqual(find(mine, "exit"), { code: 1, signal: null, after: "under 0.5 s" });
    assert.deepEqual(find(mine, "stderr"), ["mdshare-mcp: stdout closed (EPIPE), stopping"]);
  },
};

// The SDK ran oninitialized before the initialize request in the same chunk had taken clientInfo:
// an app that sent notifications/initialized without waiting for the answer was never named
// ("client":"" at mdshare). Now it is named. The wire cases' own client sends both at once.
const named = (theirs, mine, app) => {
  const fix = (c) => c.events.map((e) => (e[0] === "stand-in" ? ["stand-in", e[1].map((l) => l.replace('"client":""', `"client":"${app}"`))] : e));
  assert.ok(find(theirs, "stand-in").some((l) => l.includes('"client":""')), "the SDK sent no name");
  assert.deepEqual(mine.events, fix(theirs));
};
BEHAVIOUR["pipelined initialize / initialize, notifications/initialized and a room call in one chunk, without waiting"] = (t, m) => named(t, m, "claude-code");
BEHAVIOUR["channel / the room is gone"] = (t, m) => named(t, m, "wire-test");
BEHAVIOUR["end while watching / stdin closes while a room is watched"] = (t, m) => named(t, m, "wire-test");

/** An answer with its error message blanked, to compare the rest. */
function withoutMessage(event) {
  if (event[0] !== "out") return event;
  try {
    const m = JSON.parse(event[1]);
    if (!m.error) return event;
    return ["out", JSON.stringify({ ...m, error: { ...m.error, message: "…" } })];
  } catch {
    return event; // a long line, kept as its hash
  }
}

// The transcript was recorded on Node 22, where a watched room is a WebSocket; older Node polls
// instead, so the groups that watch a room have another transcript there (on Node 18 and 20 the two
// servers were compared by hand: the same differences as below, no others).
const LIVE = new Set(GROUPS.filter((g) => g.live).map((g) => g.name));
const noWebSocket = typeof globalThis.WebSocket !== "function" && "recorded with Node 22's WebSocket";

for (const group of Object.keys(sdk)) {
  test(`wire: ${group}`, { skip: LIVE.has(group) && noWebSocket }, () => {
    const theirs = cases(sdk[group]);
    const mine = cases(ours[group]);
    assert.deepEqual(mine.map((c) => c.name), theirs.map((c) => c.name), "the same cases ran");
    theirs.forEach((t, i) => {
      const name = `${group} / ${t.name}`;
      const m = mine[i];
      if (BEHAVIOUR[name]) return BEHAVIOUR[name](t, m);
      if (MESSAGE_ONLY.has(name)) {
        assert.deepEqual(m.events.map(withoutMessage), t.events.map(withoutMessage), name);
        for (const e of out(m).filter((l) => l.startsWith("{"))) {
          const { error } = JSON.parse(e);
          if (error?.code === -32603) assert.match(error.message, /^Invalid params: /, name);
        }
        return;
      }
      assert.deepEqual(m.events, t.events, name);
    });
  });
}

test("wire: every rewording is in what the server says now", () => {
  const filePath = TOOLS.find((t) => t.name === "send_message").inputSchema.properties.file_path.description;
  for (const [now] of REWORDED) assert.ok(SERVER_INSTRUCTIONS.includes(now) && filePath.includes(now), now);
});

test("wire: every listed difference is a case that ran", () => {
  const names = Object.entries(sdk).flatMap(([g, ev]) => cases(ev).map((c) => `${g} / ${c.name}`));
  for (const name of [...MESSAGE_ONLY, ...Object.keys(BEHAVIOUR)]) assert.ok(names.includes(name), name);
});
