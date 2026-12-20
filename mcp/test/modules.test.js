// core.js and the modules split out of it (store, rooms-store, tools, handlers) import each other. That
// works only while no module uses a core.js binding as it loads: one that does fails with a
// ReferenceError when it is the first module a program imports. Each case runs in a fresh process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const src = (name) => new URL(`../src/${name}`, import.meta.url).href;
// server.js and cli.js only define functions as they load: importing them starts nothing
const MODULES = ["store.js", "rooms-store.js", "tools.js", "handlers.js", "core.js", "server.js", "cli.js"];

/** Runs `code` as an ES module in a fresh Node process (its stdin is never read); its stdout. Fails on a non-zero exit or on stderr. */
async function fresh(code) {
  const { stdout, stderr } = await run(process.execPath, ["--input-type=module", "-e", code], { timeout: 5000 });
  assert.equal(stderr, "", "nothing on stderr");
  return stdout;
}

test("each module can be the first one a program imports", async () => {
  await Promise.all(MODULES.map((m) => fresh(`await import(${JSON.stringify(src(m))});`)));
});

test("each module imported first, then core.js: VERSION is set and every feature on lists 29 tools", async () => {
  const outs = await Promise.all(MODULES.map((m) =>
    fresh(`await import(${JSON.stringify(src(m))});
const { VERSION, toolsFor } = await import(${JSON.stringify(src("core.js"))});
const { ROOM_FEATURE_NAMES } = await import(${JSON.stringify(src("room-format.js"))});
console.log(JSON.stringify({ VERSION, tools: toolsFor(new Set(ROOM_FEATURE_NAMES)).length }));`)
  ));
  const { VERSION } = await import("../src/core.js");
  for (const [i, out] of outs.entries()) assert.deepEqual(JSON.parse(out), { VERSION, tools: 29 }, MODULES[i]);
});
