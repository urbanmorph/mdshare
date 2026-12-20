import { test } from "node:test";
import assert from "node:assert/strict";
import { linkUrl, linksUrl } from "./link-api.ts";

// Share links are addressed by their id, so tokens stay out of URL paths and logs, and a
// revoked link (whose token no longer resolves) can still be re-activated or deleted.

test("a link action goes to /api/links/<id>, never the token", () => {
  const link = { id: "abc123", token: "vw_secret" }; // as GET /api/d/:id/links returns it
  const url = linkUrl(link, "adm_key");
  assert.equal(url, "/api/links/abc123?key=adm_key");
  assert.doesNotMatch(url, /vw_secret/);
});

test("ids and keys are escaped", () => {
  assert.equal(linkUrl({ id: "a/b" }, "k&x=1"), "/api/links/a%2Fb?key=k%26x%3D1");
  assert.equal(linksUrl("doc 1", "k&x"), "/api/d/doc%201/links?key=k%26x");
});

// After a create from the site, one view link to share. The document exists whatever happens here,
// so a refusal or a lost connection gives null (the card then shows the admin link only), never a throw.
type Call = { url: string; init?: RequestInit };
const fakeFetch = (reply: () => Promise<Response>) => {
  const calls: Call[] = [];
  const f = async (url: string, init?: RequestInit) => { calls.push({ url, init }); return reply(); };
  return { calls, f };
};

test("makeViewLink: one POST for a view link labelled shared-from-site, with the admin key, and its URL back", async () => {
  const { makeViewLink } = await import("./link-api.ts");
  const { calls, f } = fakeFetch(async () => Response.json({ id: "l1", url: "https://mdshare.live/d/doc1?key=vw_abc", permission: "view" }, { status: 201 }));
  assert.equal(await makeViewLink("doc1", "adm_key", f), "https://mdshare.live/d/doc1?key=vw_abc");
  assert.equal(calls.length, 1, "one link, no retry");
  assert.equal(calls[0].url, "/api/d/doc1/links?key=adm_key");
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { permission: "view", label: "shared-from-site" });
});

test("makeViewLink: a refusal, another status, a bad reply or a lost connection gives null, once, with no retry", async () => {
  const { makeViewLink } = await import("./link-api.ts");
  const replies: [string, () => Promise<Response>][] = [
    ["rate limit", async () => Response.json({ error: "Too many requests" }, { status: 429 })],
    ["link limit", async () => Response.json({ error: "Link limit reached" }, { status: 400 })],
    ["200, not 201", async () => Response.json({ url: "https://x/d/1?key=vw_1" }, { status: 200 })],
    ["HTML from a proxy", async () => new Response("<html>", { status: 201 })],
    ["no url", async () => Response.json({}, { status: 201 })],
    ["offline", async () => { throw new TypeError("Failed to fetch"); }],
  ];
  for (const [why, reply] of replies) {
    const { calls, f } = fakeFetch(reply);
    assert.equal(await makeViewLink("doc1", "adm_key", f), null, why);
    assert.equal(calls.length, 1, `${why}: no retry`);
  }
});
