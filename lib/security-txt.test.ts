import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// /.well-known/security.txt (RFC 9116): where researchers and abuse desks find how to reach us.
// Expires must stay in the future: when this fails, move it on by a year at most.

const TXT = readFileSync(new URL("../public/.well-known/security.txt", import.meta.url), "utf8");
const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(TXT)?.[1];

test("security.txt names a contact and the policy, and hasn't expired", () => {
  assert.equal(field("Contact"), "https://mdshare.live/privacy#contact");
  assert.equal(field("Policy"), "https://mdshare.live/privacy");
  const expires = Date.parse(field("Expires") ?? "");
  assert.ok(expires > Date.now(), "Expires has passed: renew it");
  assert.ok(expires < Date.now() + 366 * 86400_000, "Expires is at most a year ahead");
});

test("the privacy page has the contact section security.txt points to", () => {
  const privacy = readFileSync(new URL("../src/pages/privacy.astro", import.meta.url), "utf8");
  assert.match(privacy, /id="contact"/);
});
