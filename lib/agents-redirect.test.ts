import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ops/agents-redirect.ruleset.json is the source of truth for the redirect rule on
// agents.mdshare.live (applied by hand to the zone, see CLAUDE.md). What the room pages load
// must not be redirected to mdshare.live: the browser blocks it across origins.
const rules = JSON.parse(readFileSync(new URL("../ops/agents-redirect.ruleset.json", import.meta.url), "utf8")).rules;
const pages = rules.find((r: { description: string }) => r.description.includes("except rooms")).expression as string;

test("the room pages' own files and Cloudflare's analytics stay on agents.mdshare.live", () => {
  for (const prefix of ["/r/", "/api/rooms", "/_astro/", "/fonts/", "/cdn-cgi/"]) {
    assert.ok(pages.includes(`not starts_with(http.request.uri.path, "${prefix}")`), prefix);
  }
});
