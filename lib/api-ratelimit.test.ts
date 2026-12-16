import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ops/api-ratelimit.ruleset.json is the source of truth for the zone's one rate-limiting rule
// (applied by hand, see CLAUDE.md). A backstop above what any real user or agent sends: a busy
// editor sends about 1 request a second (saves, polls, presence), an agent a few.
const [rule] = JSON.parse(readFileSync(new URL("../ops/api-ratelimit.ruleset.json", import.meta.url), "utf8")).rules;

test("it counts only the API, per IP, within the Free plan's limits", () => {
  assert.equal(rule.expression, '(starts_with(http.request.uri.path, "/api/"))');
  assert.deepEqual(rule.ratelimit.characteristics, ["cf.colo.id", "ip.src"]);
  assert.equal(rule.ratelimit.period, 10);
  assert.equal(rule.ratelimit.mitigation_timeout, 10);
});

test("its limit stays well above a real client's rate: at least 5 requests a second", () => {
  assert.ok(rule.ratelimit.requests_per_period / rule.ratelimit.period >= 5);
  assert.equal(rule.action, "block");
});

test("pages, /mcp and static files are never counted: the expression names /api/ only", () => {
  assert.deepEqual([...rule.expression.matchAll(/"([^"]+)"/g)].map((m) => m[1]), ["/api/"]);
});
