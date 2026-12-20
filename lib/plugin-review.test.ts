// The Claude Code plugin as Anthropic's plugin directory checks it (supporting-docs:
// plugin-findings-rules-2026-12-20.md, from claude.com/docs/plugins/pre-submission-checklist):
// the lockfile beside its package.json, the files in its folder, and a README that names
// everything the plugin runs, sends and keeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../plugins/claude-code/", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const json = (p: string) => JSON.parse(read(p));

test("the plugin's package.json lists only the launched package, in dependencies, under its own name", () => {
  const pkg = json("package.json");
  // "Naming your own package.json after the package doesn't count"
  assert.notEqual(pkg.name, "mdshare-mcp");
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, "MIT");
  assert.deepEqual(Object.keys(pkg.dependencies), ["mdshare-mcp"]);
  for (const list of ["devDependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies", "overrides", "resolutions", "workspaces", "scripts"]) {
    assert.equal(pkg[list], undefined, `package.json: no ${list}`);
  }
});

test("the plugin's lockfile: npm v2 or v3, every package from the npm registry with one sha512, no install scripts, under 2 MiB", () => {
  assert.ok(statSync(join(root, "package-lock.json")).size < 2 * 1024 * 1024, "under 2 MiB");
  const text = read("package-lock.json");
  assert.doesNotMatch(text, /^(<<<<<<<|=======|>>>>>>>)/m, "no Git conflict marks");
  const lock = JSON.parse(text);
  assert.ok([2, 3].includes(lock.lockfileVersion), `lockfileVersion ${lock.lockfileVersion}`);
  assert.equal(lock.name, json("package.json").name);
  const packages = Object.entries(lock.packages as Record<string, Record<string, unknown>>).filter(([k]) => k !== "");
  assert.ok(packages.length > 1, "the package and what it needs");
  for (const [path, p] of packages) {
    assert.match(String(p.resolved), /^https:\/\/registry\.npmjs\.org\//, `${path}: from the npm registry`);
    assert.match(String(p.integrity), /^sha512-[A-Za-z0-9+/]+=*$/, `${path}: one sha512 hash`);
    for (const flag of ["hasInstallScript", "inBundle", "bundleDependencies", "bundledDependencies", "link"]) {
      assert.equal(p[flag], undefined, `${path}: ${flag}`);
    }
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
  for (const f of [".npmrc", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"]) assert.ok(!files.includes(f), f);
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
  const version = json(".claude-plugin/plugin.json").version;
  assert.ok(section.includes(`npx -y mdshare-mcp@${version}`), "README section names the launcher");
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
