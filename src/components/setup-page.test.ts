import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Set up your app (/install-mdshare-plugin): on top, the app picker for every app with its steps,
// where the header's Start a room lands; below, the plugin guide with everything it said.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");
const PAGE = read("src/pages/install-mdshare-plugin.astro");
const PICKER = read("components/ui/app-picker.tsx");

test("search: the title, description, canonical and FAQ markup stay as they were", () => {
  assert.match(PAGE, /const title = "Install the mdshare plugin: Claude Code, Codex, Antigravity and Cursor \| mdshare";/);
  assert.match(PAGE, /const description = "Install mdshare as a plugin in Claude Code, Codex, Antigravity or Cursor: all 29 tools and the skill, one exact tested version, no manual MCP config\.";/);
  assert.match(PAGE, /canonical="https:\/\/mdshare\.live\/install-mdshare-plugin"/);
  assert.match(PAGE, /set:html=\{JSON\.stringify\(faqJsonLd\(faqs\)\)\}/);
  assert.match(PAGE, /<FaqSection faqs=\{faqs\} \/>/);
  assert.equal([...PAGE.matchAll(/\bq: "/g)].length, 6);
});

test("the top: one h1, then the app picker in #start, then the sentence that opens a room", () => {
  assert.equal(PAGE.match(/<h1\b/g)?.length, 1);
  const start = PAGE.slice(PAGE.indexOf('id="start"'), PAGE.indexOf('id="plugin"'));
  assert.ok(start.length > 0);
  assert.match(start, /<AppPicker client:load \/>/);
  assert.match(start, /<SayCopy text=\{FIRST_ROOM\}/);
  assert.match(PAGE, /const FIRST_ROOM = "Open an mdshare agent room called Budget review with Daniel\.";/);
  assert.match(PAGE, /Were you sent an invite\?/);
});

test("the picker covers every app, each with where to go, what to paste, how new messages reach you, and the check", () => {
  assert.match(PICKER, /AGENT_APPS\.map\(/);
  assert.match(PICKER, /\{app\.where\}/);
  assert.match(PICKER, /\{app\.snippet\}/);
  assert.match(PICKER, /\{newsFor\(app\)\}/);
  assert.match(PICKER, /Check it worked:/);
  assert.match(PICKER, /<ol\b/, "numbered steps");
  assert.match(PICKER, /<CopyButton key=\{app\.id\} text=\{app\.snippet\}/);
});

test("the plugin guide keeps its anchors, every command and its notes", () => {
  for (const id of ["claude-code", "codex", "antigravity", "cursor", "how-to-use", "why-plugin", "uninstall"]) assert.match(PAGE, new RegExp(`id="${id}"`), id);
  for (const cmd of [
    "/plugin marketplace add urbanmorph/mdshare",
    "/plugin install mdshare@urbanmorph",
    "codex plugin marketplace add urbanmorph/mdshare",
    "codex plugin add mdshare@urbanmorph",
    "git clone https://github.com/urbanmorph/mdshare.git",
    "agy plugin install ./mdshare/plugins/claude-code",
    "/plugin uninstall mdshare@urbanmorph",
  ]) assert.match(PAGE, new RegExp(`<SayCopy text="${cmd.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"`), cmd);
  assert.match(PAGE, /<pre><code>\{LOCAL_SERVER_CONFIG\}<\/code><\/pre>/);
  for (const note of [
    "That installs:", "29 tools for uploading, reading, editing", "activates Claude on natural-language requests",
    "codex plugin marketplace upgrade", "keep only one of the two", "codex mcp remove mdshare", "codex mcp add mdshare --url",
    "git -C mdshare pull", "allow network", "Cursor Directory", "Add to Cursor", "~/.cursor/mcp.json", "makes npx check for a newer version",
    "share this markdown with me", "send this doc to my designer for feedback", "publish these notes as a link", "give me an edit link for this doc",
    "One-command install", "The skill layer", "Tested versions", "manual setup guide", "~/.mdshare-mcp/",
  ]) assert.ok(PAGE.includes(note), note);
});
