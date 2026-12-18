// The staging Worker (wrangler.jsonc env.staging, scripts/deploy-staging.mjs) must never share
// anything with the live site, and must stay out of search engines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stagingConfig, withNoindex, STAGING_ROBOTS } from "../scripts/deploy-staging.mjs";

const text = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const live = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
const staging = stagingConfig(text);

test("staging is its own Worker, with its own database and file bucket", () => {
  assert.equal(staging.name, "mdshare-staging");
  assert.notEqual(staging.name, live.name);
  assert.equal(staging.d1_databases.length, 1);
  assert.equal(staging.d1_databases[0].binding, "DB");
  assert.notEqual(staging.d1_databases[0].database_id, live.d1_databases[0].database_id);
  assert.notEqual(staging.d1_databases[0].database_name, live.d1_databases[0].database_name);
  assert.equal(staging.r2_buckets[0].binding, "FILES");
  assert.notEqual(staging.r2_buckets[0].bucket_name, live.r2_buckets[0].bucket_name);
  assert.equal(staging.routes, undefined, "staging has no address but its workers.dev one");
});

// wrangler doesn't copy these into an environment: one missing here would deploy a staging Worker
// with no rooms, and the first sign would be a 500.
test("staging has every binding the live Worker has", () => {
  assert.deepEqual(staging.durable_objects, live.durable_objects);
  assert.deepEqual(staging.d1_databases.map((d: { binding: string }) => d.binding), live.d1_databases.map((d: { binding: string }) => d.binding));
  assert.deepEqual(staging.r2_buckets.map((b: { binding: string }) => b.binding), live.r2_buckets.map((b: { binding: string }) => b.binding));
});

test("the live site has no staging marker", () => {
  assert.equal(live.vars?.STAGING, undefined);
  assert.equal(staging.vars.STAGING, "1");
});

test("a staging build tells search engines to keep out, once", () => {
  const built = "# Security headers\n/*\n  X-Frame-Options: DENY\n";
  const once = withNoindex(built);
  assert.match(once, /\n\/\*\n {2}X-Robots-Tag: noindex, nofollow\n$/);
  assert.ok(once.startsWith(built.trimEnd()), "the site's own headers are kept");
  assert.equal(withNoindex(once), once);
  assert.match(STAGING_ROBOTS, /^User-agent: \*\nDisallow: \/$/m);
  assert.doesNotMatch(STAGING_ROBOTS, /Allow: |Sitemap/);
});
