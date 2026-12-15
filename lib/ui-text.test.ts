import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Words on screen, from the December 2026 text audit (checklist section 9).
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("the admin key is not offered to AI apps that refuse admin links", () => {
  for (const file of ["components/ui/link-manager.tsx", "src/components/DocumentParts.tsx"]) {
    assert.doesNotMatch(read(file), /Claude(,| and) Cursor/, file);
  }
});

test("the share links panel has one name", () => {
  for (const file of ["src/components/DocumentView.tsx", "src/components/DocumentParts.tsx", "components/ui/link-manager.tsx", "components/ui/shortcuts-help.tsx", "src/components/Home.tsx"]) {
    assert.doesNotMatch(read(file), /Share Links|links panel|Toggle share links|Share links panel/, file);
  }
});

test("permissions use the same words everywhere", () => {
  assert.doesNotMatch(read("src/components/DocumentView.tsx"), /Read-only/);
  assert.match(read("components/ui/link-manager.tsx"), /View[\s\S]*Comment[\s\S]*Edit/);
});

test("a document is a document, not a note", () => {
  assert.doesNotMatch(read("src/components/DocumentParts.tsx"), /\bnote\b/);
});

test("loading messages say what happens, in plain words", () => {
  const src = read("components/ui/spinner.tsx");
  assert.doesNotMatch(src, /gremlins|Minting|Rounding up|Generating share links/);
  assert.doesNotMatch(src, /\.\.\./, "use the … character");
});

test("buttons use sentence case", () => {
  const titleCase = /Post Comment|Copy Link|Generate New Link|Generate Link|Open Document|Admin Key|Create & Get Share Links|For Developers & AI Agents|Keyboard Shortcuts/;
  for (const file of ["components/editor/comment-sidebar.tsx", "components/ui/link-manager.tsx", "src/components/Home.tsx", "components/ui/shortcuts-help.tsx"]) {
    assert.doesNotMatch(read(file), titleCase, file);
  }
});

test("comments are reopened, not unresolved", () => {
  assert.doesNotMatch(read("components/editor/comment-sidebar.tsx"), /Unresolve/);
});

test("save and error messages say what to do next", () => {
  assert.doesNotMatch(read("lib/use-document-sync.ts"), /"Save failed"/);
  assert.doesNotMatch(read("src/components/Home.tsx"), /Something went wrong/);
  assert.doesNotMatch(read("lib/save-status.ts"), /\.\.\./);
});

test("not-found pages say a link may be revoked and who to ask", () => {
  assert.match(read("lib/link-gone.ts"), /revoked/, "the shared sentence");
  const page = read("src/pages/404.astro");
  assert.match(page, /LINK_GONE/);
  assert.match(page, /person who shared it/);
  // a document link that opens nothing gets the same page
  assert.match(read("src/pages/d/[id].astro"), /ASSETS\.fetch\(new URL\("\/404"/);
});

test("the light-editor tooltip uses the same key name as the shortcuts list", () => {
  assert.doesNotMatch(read("components/editor/toolbar.tsx"), /\(Cmd\+Shift\+J\)/);
});

// What the API and the hosted server tell people and agents (checklist section 9).

test("a refused or unknown key says what to do next", () => {
  const src = read("lib/authorize.ts");
  assert.doesNotMatch(src, /error: "Forbidden"/);
  assert.doesNotMatch(src, /error: "Not found"/);
});

test("a patch that changed nothing says why", () => {
  assert.match(read("src/pages/api/d/[id].ts"), /applied: 0, error:/);
});

test("link errors give the next step and the valid values", () => {
  for (const file of ["src/pages/api/d/[id]/links.ts", "src/pages/api/links/[token].ts"]) {
    const src = read(file);
    assert.match(src, /Revoke a link first/, file);
    assert.doesNotMatch(src, /error: "Invalid permission" \}/, file);
  }
});

test("room errors name only tools the hosted server has, and say what to do", () => {
  const src = read("lib/room.ts");
  assert.doesNotMatch(src, /generate_link/);
  assert.doesNotMatch(src, /This room is dormant: nobody you're writing to has checked in for a whole message lifetime"/);
  assert.match(src, /Unread messages expire after/);
});

test("the hosted instructions agree with what the tools return", () => {
  const src = read("lib/hosted-mcp.ts");
  assert.match(src, /how_to_get_updates/);
  assert.doesNotMatch(src, /the "watch" note/);
  assert.doesNotMatch(src, /Elsewhere, tell your user to ask you to check/);
  assert.doesNotMatch(src, /It waits until they pick it up/);
  assert.equal((src.match(/receive_messages returns/g) ?? []).length, 1, "the cursor rule, once");
});

// One style for API errors: each starts with a capital letter, like a sentence. A message about a
// field names it: "The label must be text", not "label must be a string".
test("API and room errors start with a capital letter", () => {
  const files = [
    ...["documents.ts", "d/[id].ts", "d/[id]/comments.ts", "d/[id]/presence.ts", "d/[id]/links.ts", "d/[id]/expiry.ts", "links/[token].ts"].map((f) => `src/pages/api/${f}`),
    "lib/request.ts", "lib/commit.ts", "lib/room.ts", "lib/room-api.ts", "lib/hosted-mcp.ts", "lib/authorize.ts",
  ];
  const lower: string[] = [];
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/(?:\berror:\s*|toolError\()\s*["`]([^"`]+)["`]/g)) {
      // "conflict" is the 409's code word, which clients compare; "mdshare" is always lowercase.
      if (/^[a-z]/.test(m[1]) && m[1] !== "conflict" && !m[1].startsWith("mdshare")) lower.push(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual(lower, []);
});
