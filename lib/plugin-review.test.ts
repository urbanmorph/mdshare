// The Claude Code plugin as Anthropic's plugin directory checks it (supporting-docs:
// plugin-findings-rules-2026-12-20.md, from claude.com/docs/plugins/pre-submission-checklist):
// a package.json and lockfile that pin the launched package, the files in its folder, and a
// README that names everything the plugin runs, sends and keeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "../mcp/src/core.js";

const root = fileURLToPath(new URL("../plugins/claude-code/", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const json = (p: string) => JSON.parse(read(p));

test("the plugin's package.json lists only the launched package, at the package's exact version, under its own name", () => {
  // Decided 2026-12-21: since 1.10.0 the package has no dependency, so the lockfile costs about
  // 0.2 MB per install (27 MB before). The directory warns when a plugin that runs npx has none.
  const pkg = json("package.json");
  // "Naming your own package.json after the package doesn't count"
  assert.equal(pkg.name, "mdshare-claude-code-plugin");
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.version, json(".claude-plugin/plugin.json").version);
  assert.deepEqual(pkg.dependencies, { "mdshare-mcp": VERSION });
  for (const list of ["devDependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies", "overrides", "resolutions", "workspaces", "scripts"]) {
    assert.equal(pkg[list], undefined, `package.json: no ${list}`);
  }
});

test("the plugin's lockfile (npm v3) locks mdshare-mcp at that version from the npm registry, and nothing else", () => {
  assert.ok(statSync(join(root, "package-lock.json")).size < 64 * 1024, "under 64 KiB");
  const text = read("package-lock.json");
  assert.doesNotMatch(text, /^(<<<<<<<|=======|>>>>>>>)/m, "no Git conflict marks");
  const lock = JSON.parse(text);
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.name, json("package.json").name);
  assert.deepEqual(lock.packages[""].dependencies, { "mdshare-mcp": VERSION });
  // the package has no dependency: the lockfile holds the root and mdshare-mcp only
  assert.deepEqual(Object.keys(lock.packages).sort(), ["", "node_modules/mdshare-mcp"]);
  const p = lock.packages["node_modules/mdshare-mcp"];
  assert.equal(p.version, VERSION);
  assert.equal(p.resolved, `https://registry.npmjs.org/mdshare-mcp/-/mdshare-mcp-${VERSION}.tgz`);
  assert.match(String(p.integrity), /^sha512-[A-Za-z0-9+/]+=*$/, "one sha512 hash");
  assert.equal(p.dependencies, undefined, "mdshare-mcp needs no other package");
  for (const flag of ["hasInstallScript", "inBundle", "bundleDependencies", "bundledDependencies", "link"]) {
    assert.equal(p[flag], undefined, flag);
  }
});

test("the plugin folder holds only text and complete images: one lockfile, no node_modules or .npmrc", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(p.slice(root.length));
    }
  };
  walk(root);
  assert.ok(!existsSync(join(root, "node_modules")), "no node_modules: Claude Code installs it at install time");
  // one lockfile, npm's; no .npmrc to point npm at another registry
  for (const f of [".npmrc", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"]) assert.ok(!files.includes(f), `no ${f}`);
  const text = /\.(json|md)$/;
  for (const f of files) {
    assert.ok(statSync(join(root, f)).size <= 256 * 1024, `${f}: 256 KiB at most`);
    if (f.endsWith(".png")) assert.deepEqual([...readFileSync(join(root, f)).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${f}: a PNG`);
    else assert.match(f, text, `${f}: a text file`);
  }
  // the launcher: npx, -y and the pinned package, with no shell and no other npx option
  const server = json(".mcp.json").mcpServers.mdshare;
  assert.deepEqual(Object.keys(server).sort(), ["args", "command"]);
  assert.equal(server.command, "npx");
  assert.equal(server.args.length, 2);
});

/** The hosts the npm package names in its code (mcp/src), such as mdshare.live. */
function packageHosts() {
  const src = fileURLToPath(new URL("../mcp/src/", import.meta.url));
  const hosts = new Set<string>();
  for (const f of readdirSync(src).filter((n) => n.endsWith(".js"))) {
    for (const m of readFileSync(join(src, f), "utf8").matchAll(/\b(?:https?|wss?):\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g)) hosts.add(m[1]);
  }
  return [...hosts];
}

test("the plugin README says what it runs, sends and keeps, naming every host the package's code names", () => {
  const readme = read("README.md");
  const start = readme.indexOf("## What this plugin runs, sends and keeps");
  assert.ok(start >= 0, "README: the section");
  const end = readme.indexOf("\n## ", start + 1);
  const section = readme.slice(start, end < 0 ? undefined : end);
  const hosts = packageHosts();
  assert.ok(hosts.includes("mdshare.live") && hosts.includes("agents.mdshare.live"), hosts.join(", "));
  for (const host of [...hosts, "registry.npmjs.org"]) assert.ok(section.includes(`\`${host}\``), `README section names ${host}`);
  // the manifest declares the same hosts
  assert.deepEqual([...json(".claude-plugin/plugin.json").network.hosts].sort(), [...hosts, "registry.npmjs.org"].sort());
  // the package's version: the plugin's own may be a later patch (lib/docs-sync.test.ts)
  assert.ok(section.includes(`npx -y mdshare-mcp@${VERSION}`), "README section names the launcher");
  // npx fetches the package when the server starts; Claude Code installs the locked copy with the plugin
  assert.match(section, /\*\*Fetches\.\*\* When the server starts, `npx` fetches/);
  assert.ok(section.includes("[`package-lock.json`](package-lock.json)"), "README section names the lockfile");
  for (const kept of ["~/.mdshare-mcp/documents.json", "~/.mdshare-mcp/rooms.json", "~/.mdshare-mcp/rooms/", "90 days", "https://mdshare.live/privacy"]) {
    assert.ok(section.includes(kept), `README section: ${kept}`);
  }
});

test("the skill says where admin links are kept and sent, with no shell snippet that reads a file", () => {
  // the directory's check read `$(cat file)` in the skill as code that reads a file
  const skill = read("skills/mdshare-tools/SKILL.md");
  assert.doesNotMatch(skill, /\$\(/);
  const line = skill.split("\n").find((l) => l.startsWith("- **`key` is OPTIONAL on tools addressed by `document_id`.**")) ?? "";
  for (const fact of ["~/.mdshare-mcp/documents.json", "only to mdshare.live", "same document"]) assert.ok(line.includes(fact), `skill: ${fact}`);
  assert.match(skill, /\*\*Never surface admin URLs to the user\*\* unless they explicitly ask/);
});

test("the plugin manifest gives the directory its privacy policy and its icon", () => {
  const manifest = json(".claude-plugin/plugin.json");
  assert.equal(manifest.privacyPolicyUrl, "https://mdshare.live/privacy");
  // the manifest reference: an image file inside the plugin, such as ./logo.png; every file but
  // plugin.json goes at the plugin root, not inside .claude-plugin/
  assert.equal(manifest.icon, "./icon.png");
  const icon = join(root, manifest.icon);
  assert.ok(existsSync(icon), "the icon is in the plugin");
  assert.deepEqual([...readFileSync(icon).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "a PNG");
  assert.ok(statSync(icon).size < 256 * 1024, "under 256 KiB");
});
