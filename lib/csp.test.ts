import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { SECURITY_HEADERS } from "./security-headers.ts";
import { INLINE_SCRIPT_HASHES } from "./csp-hashes.ts";
import { inlineScriptBodies, scriptHash } from "./csp-sources.ts";

// The CSP runs only the inline scripts it lists by hash: no 'unsafe-inline' or 'unsafe-eval' for
// scripts, so an injected script can't run. And the browser may connect only to mdshare itself,
// Cloudflare's analytics beacon and Turnstile, so nothing it reads can be sent elsewhere.

const csp = SECURITY_HEADERS["Content-Security-Policy"];
const directive = (name: string) => new RegExp(`(?:^|; )${name} ([^;]*)`).exec(csp)?.[1].split(" ") ?? [];

test("the hashes match today's inline scripts: run scripts/csp-hashes.mjs after changing one", async () => {
  const want = [...new Set((await inlineScriptBodies()).map(scriptHash))].sort();
  assert.deepEqual([...INLINE_SCRIPT_HASHES].sort(), want);
});

test("scripts: our own, Turnstile's and the beacon's, and inline ones only by hash", () => {
  const src = directive("script-src");
  assert.ok(!src.includes("'unsafe-inline'") && !src.includes("'unsafe-eval'"), src.join(" "));
  for (const h of INLINE_SCRIPT_HASHES) assert.ok(src.includes(h), `missing ${h}`);
  assert.deepEqual(src.filter((s) => !s.startsWith("'sha256-")),
    ["'self'", "https://static.cloudflareinsights.com", "https://challenges.cloudflare.com"]);
});

test("connections: mdshare itself, the analytics beacon and Turnstile only", () => {
  assert.deepEqual(directive("connect-src"), ["'self'", "https://cloudflareinsights.com", "https://challenges.cloudflare.com"]);
});

test("no plugins, no <base> elsewhere, forms only to mdshare", () => {
  assert.deepEqual(directive("object-src"), ["'none'"]);
  assert.deepEqual(directive("base-uri"), ["'self'"]);
  assert.deepEqual(directive("form-action"), ["'self'"]);
});

// After a build: every inline script in the built pages is one the CSP lists. (Pages the Worker
// renders use the same scripts: the theme and Astro's island starters, from the same sources.)
test("every inline script in the built pages is listed (skipped without a build)", { skip: !existsSync(new URL("../dist", import.meta.url)) }, () => {
  const dir = new URL("../dist/", import.meta.url);
  const pages = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".html"));
  assert.ok(pages.length > 0);
  for (const f of pages) {
    for (const m of readFileSync(new URL(f, dir), "utf8").matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/type="application\/(ld\+)?json"/.test(m[1])) continue;
      assert.ok(INLINE_SCRIPT_HASHES.includes(scriptHash(m[2])), `${f}: an inline script the CSP doesn't list: ${m[2].slice(0, 60)}`);
    }
  }
});
