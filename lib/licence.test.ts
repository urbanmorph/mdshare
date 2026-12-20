// Each folder that is published or installed on its own carries the repository's licence,
// so the npm tarball and a plugin copied into an app's cache say MIT, as their manifests do.
// plugins/claude-code is left out: lib/plugin-review.test.ts keeps that folder to .json, .md and PNG files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("each distributed folder's LICENSE is the root LICENSE", () => {
  const root = read("LICENSE");
  assert.match(root, /^MIT License\n\nCopyright \(c\) \d{4} UrbanMorph\n/);
  for (const dir of ["mcp", "plugins/codex", "plugins/mdshare-cursor"]) {
    assert.equal(read(`${dir}/LICENSE`), root, `${dir}/LICENSE`);
  }
});
