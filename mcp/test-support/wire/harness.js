// Helpers for the wire tests (test/wire.test.js), outside test/ so that the root `node --test` does not run them as tests.
// Runs the wire cases (cases.js) against `node <repo>/mcp/index.js` as a real process: raw bytes in on
// stdin, every byte of stdout and stderr, the exit code and when it came. The transcript is the same
// for any server that speaks MCP over stdio the same way, whatever it is built with.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandIn } from "./stand-in.js";
import { GROUPS } from "./cases.js";

const ALL_FEATURES = "managers,brief,tasks,limits,away,names,recording";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bucket = (ms) => (ms < 500 ? "under 0.5 s" : ms < 2500 ? "0.5 to 2.5 s" : "over 2.5 s");

function normalize(text, { home, port, repo }) {
  return text.split(home).join("$HOME").split(String(port)).join("$PORT").split(repo).join("$REPO")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "$TIME");
}

/** What stands for the server's prose in a transcript (see maskProse). */
export const PROSE = "<prose>";

/** Replaces every non-empty string under a "description" key, at any depth. */
function maskDescriptions(v) {
  if (Array.isArray(v)) return v.map(maskDescriptions);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "description" && typeof x === "string" && x ? PROSE : maskDescriptions(x)]));
}

/**
 * A line with the server's prose replaced: an initialize answer's instructions, and in a tools/list
 * answer each tool's description and every description inside its inputSchema. The wire cases compare
 * protocol behaviour; the wording is pinned elsewhere (the freeze, the shared fixtures, the tests of
 * each sentence). Only a non-empty string is replaced, so a missing text still shows. A line that isn't
 * such an answer, or isn't JSON, is kept byte for byte.
 */
export function maskProse(line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return line;
  }
  const r = m?.result;
  if (!r || typeof r !== "object") return line;
  if (typeof r.instructions === "string" && r.instructions) return JSON.stringify({ ...m, result: { ...r, instructions: PROSE } });
  if (Array.isArray(r.tools)) {
    const tools = r.tools.map((t) => ({
      ...t,
      ...(typeof t?.description === "string" && t.description ? { description: PROSE } : {}),
      ...(t?.inputSchema ? { inputSchema: maskDescriptions(t.inputSchema) } : {}),
    }));
    return JSON.stringify({ ...m, result: { ...r, tools } });
  }
  return line;
}

/** A long line as its hash, so the transcript stays small; equal hashes mean equal bytes. */
function shorten(line) {
  if (line.length <= 4000) return line;
  return `<${Buffer.byteLength(line)} bytes, sha256 ${createHash("sha256").update(line).digest("hex").slice(0, 16)}, starts ${line.slice(0, 80)}>`;
}

async function runGroup(group, { repo, standIn, node }) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "mdshare-wire-")));
  const env = { ...process.env, HOME: home, MDSHARE_URL: standIn.url, MDSHARE_ROOM_FEATURES: ALL_FEATURES, ...(group.env || {}) };
  const child = spawn(node, [join(repo, "mcp/index.js")], { env, stdio: ["pipe", "pipe", "pipe"] });
  const events = [];
  const lines = [];
  let partial = Buffer.alloc(0);
  let stderr = "";
  let exited = null;
  const exitedP = new Promise((r) => child.on("exit", (code, signal) => { exited = { code, signal, at: Date.now() }; r(); }));
  const norm = (t) => normalize(t, { home, port: standIn.port, repo });
  child.stdout.on("data", (d) => {
    partial = Buffer.concat([partial, d]);
    let i;
    while ((i = partial.indexOf(10)) >= 0) {
      const line = partial.subarray(0, i).toString("utf8");
      partial = partial.subarray(i + 1);
      lines.push(line);
      // a sync ping's answer only says the server got this far: it is not part of the case
      if (!/^\{"result":\{\},"jsonrpc":"2\.0","id":"sync-\d+"\}$/.test(line)) events.push(["out", shorten(norm(maskProse(line)))]);
    }
  });
  child.stdout.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stderr.on("data", (d) => { stderr += d; });
  const waitFor = async (test, ms) => {
    const until = Date.now() + ms;
    while (!test() && Date.now() < until && !exited) await sleep(5);
    return test();
  };
  let syncs = 0;
  let t0 = null;
  const write = (data) => { if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(data); };
  let since = 0; // lines before the current case's mark
  const caseLines = () => lines.slice(since).filter((l) => !l.includes('"id":"sync-')).length;
  for (const step of group.steps) {
    if (step.mark) { events.push(["mark", step.mark]); since = lines.length; }
    if (step.send !== undefined) write(step.send);
    if (step.msg) write(JSON.stringify(step.msg) + "\n");
    if (step.chunks) for (const c of step.chunks) { write(c); await sleep(30); }
    if (step.wait) await sleep(step.wait);
    if (step.lines) {
      // lines: n waits until the case has n lines of its own (the sync pings' answers don't count)
      if (!(await waitFor(() => caseLines() >= step.lines, step.timeout ?? 3000))) events.push(["mark", `waited ${step.timeout ?? 3000} ms for ${step.lines} line(s)`]);
    }
    if (step.sync) {
      const id = `sync-${++syncs}`;
      write(JSON.stringify({ jsonrpc: "2.0", id, method: "ping" }) + "\n");
      if (!(await waitFor(() => lines.some((l) => l.includes(`"id":"${id}"`)), step.timeout ?? 2000))) events.push(["mark", `no answer to ${id}`]);
      await sleep(25);
    }
    if (step.connected) await waitFor(() => standIn.connected(), 3000);
    if (step.room) standIn.send(step.room);
    if (step.roomClose) standIn.close(...step.roomClose);
    if (step.pauseStdout) { child.stdout.pause(); await sleep(step.pauseStdout); child.stdout.resume(); }
    if (step.closeStdout) { t0 = Date.now(); child.stdout.destroy(); }
    if (step.end) { t0 = Date.now(); child.stdin.end(); }
    if (step.kill) { t0 = Date.now(); child.kill(step.kill); }
  }
  if (t0 === null) { t0 = Date.now(); child.stdin.end(); }
  await Promise.race([exitedP, sleep(group.exitWithin ?? 4000)]);
  if (!exited) {
    events.push(["exit", `still running ${group.exitWithin ?? 4000} ms after the end`]);
    child.kill("SIGKILL");
    await exitedP;
  } else {
    events.push(["exit", { code: exited.code, signal: exited.signal, after: bucket(exited.at - t0) }]);
  }
  if (partial.length) events.push(["out without newline", norm(partial.toString("utf8"))]);
  // stack frames name files inside the server: keep the message, not where it was thrown
  const errLines = norm(stderr).split("\n").filter((l) => l && !/^\s+at /.test(l) && !/^Node\.js v/.test(l));
  if (errLines.length) events.push(["stderr", errLines]);
  if (standIn.log.length) events.push(["stand-in", standIn.log.map((e) => JSON.stringify(e))]);
  return events;
}

/** Every group's transcript, keyed by group name. Groups run a few at a time, each with its own stand-in. */
export async function runAll(repo, { node = process.execPath, only, parallel = 4 } = {}) {
  const groups = GROUPS.filter((g) => !only || only.includes(g.name));
  const out = {};
  let next = 0;
  const worker = async () => {
    while (next < groups.length) {
      const group = groups[next++];
      const standIn = await startStandIn();
      try {
        out[group.name] = await runGroup(group, { repo, standIn, node });
      } finally {
        standIn.stop();
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  return Object.fromEntries(groups.map((g) => [g.name, out[g.name]]));
}

/** The transcript cut at its marks: one entry per case, for counting matches. */
export function cases(events) {
  const out = [];
  let cur = { name: "(start)", events: [] };
  for (const e of events) {
    if (e[0] === "mark" && !/^(waited|no answer)/.test(e[1])) { out.push(cur); cur = { name: e[1], events: [] }; }
    else cur.events.push(e);
  }
  out.push(cur);
  return out.filter((c) => c.name !== "(start)" || c.events.length);
}

// node mcp/test-support/wire/harness.js <repo dir> <out.json> [group ...]
if (process.argv[2] && import.meta.url === `file://${process.argv[1]}`) {
  const [repo, file, ...only] = process.argv.slice(2);
  const { writeFile } = await import("node:fs/promises");
  const result = await runAll(repo, { only: only.length ? only : undefined });
  await writeFile(file, JSON.stringify(result, null, 1) + "\n");
  console.log(`wrote ${file}: ${Object.keys(result).length} groups`);
}
