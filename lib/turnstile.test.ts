import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyTurnstile, SITEVERIFY } from "./turnstile.ts";

// The server's half of Turnstile: send the browser's token to Cloudflare, answer pass, fail or none.

type Call = { url: string; body: FormData };
function fakeFetch(answer: unknown, calls: Call[] = [], status = 200) {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body as FormData });
    return new Response(JSON.stringify(answer), { status });
  }) as unknown as typeof fetch;
}

test("pass when Cloudflare accepts the token; it sends the secret, token and IP", async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile("tok", "sec", "1.2.3.4", fakeFetch({ success: true }, calls)), "pass");
  assert.equal(calls[0].url, SITEVERIFY);
  assert.equal(calls[0].body.get("secret"), "sec");
  assert.equal(calls[0].body.get("response"), "tok");
  assert.equal(calls[0].body.get("remoteip"), "1.2.3.4");
});

test("fail when Cloudflare refuses it", async () => {
  assert.equal(await verifyTurnstile("tok", "sec", "1.2.3.4", fakeFetch({ success: false, "error-codes": ["invalid-input-response"] })), "fail");
});

test("none without a token or a secret, and Cloudflare is not asked", async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile(null, "sec", "1.2.3.4", fakeFetch({ success: true }, calls)), "none");
  assert.equal(await verifyTurnstile("", "sec", "1.2.3.4", fakeFetch({ success: true }, calls)), "none");
  assert.equal(await verifyTurnstile("tok", undefined, "1.2.3.4", fakeFetch({ success: true }, calls)), "none");
  assert.equal(calls.length, 0);
});

test("none when Cloudflare can't be reached or answers badly", async () => {
  const down = (async () => { throw new Error("network"); }) as unknown as typeof fetch;
  assert.equal(await verifyTurnstile("tok", "sec", "1.2.3.4", down), "none");
  assert.equal(await verifyTurnstile("tok", "sec", "1.2.3.4", fakeFetch({}, [], 500)), "none");
});

test("an overlong token is a fail without asking Cloudflare", async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile("x".repeat(2049), "sec", "1.2.3.4", fakeFetch({ success: true }, calls)), "fail");
  assert.equal(calls.length, 0);
});

test("only documents made in the browser (paste, blank) record a check", async () => {
  const { checksCreate } = await import("./turnstile.ts");
  assert.equal(checksCreate("paste"), true);
  assert.equal(checksCreate("blank"), true);
  for (const s of ["upload", "mcp", "cli", "vscode", "obsidian", "api"] as const) assert.equal(checksCreate(s), false);
});

test("the browser checks only on mdshare.live (its key) and locally (Cloudflare's test key)", async () => {
  const { siteKeyFor, SITE_KEY } = await import("./turnstile-client.ts");
  assert.equal(siteKeyFor("mdshare.live"), SITE_KEY);
  assert.match(SITE_KEY, /^0x4[A-Za-z0-9_-]+$/, "a real site key, so mdshare.live runs the check");
  assert.equal(siteKeyFor("localhost"), "1x00000000000000000000BB");
  assert.equal(siteKeyFor("evil.example"), null);
  assert.equal(siteKeyFor("agents.mdshare.live"), null);
});
