import { test } from "node:test";
import assert from "node:assert/strict";
import { generateToken, generateMemberKey, verifyToken, hashToken } from "./tokens.ts";

// Markdown renderers and terminal auto-linkers drop a URL's trailing "_" or "-", and a
// share link whose key ends in one then opens a 404.
test("tokens never end in '_' or '-'", () => {
  for (let i = 0; i < 5000; i++) {
    for (const p of ["admin", "edit", "view", "comment"] as const) {
      assert.match(generateToken(p), /[A-Za-z0-9]$/);
    }
  }
});

test("tokens keep their prefix and length, and still verify", async () => {
  const t = generateToken("edit");
  assert.match(t, /^edt_[A-Za-z0-9_-]{31}[A-Za-z0-9]$/);
  assert.ok(await verifyToken(t, await hashToken(t)));
});

test("tokens are unique", () => {
  const seen = new Set(Array.from({ length: 10000 }, () => generateToken("view")));
  assert.equal(seen.size, 10000);
});

test("room member keys use the same generator with the mbr_ prefix", async () => {
  const k = generateMemberKey();
  assert.match(k, /^mbr_[A-Za-z0-9_-]{31}[A-Za-z0-9]$/);
  assert.equal(await verifyToken(k, await hashToken(k)), true);
});
