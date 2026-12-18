// Days left without a browser (spec Part E): the helper, and the tool replies that carry expires_at.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daysLeft, withDaysLeft } from "../src/expiry.js";
import { handleTool } from "../src/core.js";

const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const DAY = 86400_000;
const at = (ms) => new Date(NOW + ms).toISOString();

test("daysLeft: the nearest whole day, 0 under 24 hours; null with no expiry or an unreadable one", () => {
  const H = 3600_000, M = 60_000;
  assert.equal(daysLeft(at(DAY), NOW), 1, "exactly 24 hours");
  assert.equal(daysLeft(at(36 * H - 1), NOW), 1);
  assert.equal(daysLeft(at(36 * H), NOW), 2, "a half day rounds up");
  assert.equal(daysLeft(at(11 * DAY + 23 * H), NOW), 12);
  assert.equal(daysLeft(at(89 * DAY + 23 * H + 59 * M), NOW), 90);
  assert.equal(daysLeft(at(7 * DAY + 11 * H), NOW), 7);
  assert.equal(daysLeft(at(7 * DAY + 13 * H), NOW), 8);
  assert.equal(daysLeft(at(23 * H + 59 * M), NOW), 0, "under 24 hours: not rounded up");
  assert.equal(daysLeft(at(0), NOW), 0);
  assert.ok(daysLeft(at(-1), NOW) < 0, "past: below zero");
  assert.equal(daysLeft(null, NOW), null);
  assert.equal(daysLeft(undefined, NOW), null);
  assert.equal(daysLeft("not a date", NOW), null);
});

test("withDaysLeft keeps the timestamp and adds the days in brackets", () => {
  assert.equal(withDaysLeft(at(12 * DAY), NOW), `${at(12 * DAY)} (in 12 days)`);
  assert.equal(withDaysLeft(at(DAY), NOW), `${at(DAY)} (in 1 day)`);
  assert.equal(withDaysLeft(at(DAY - 1), NOW), `${at(DAY - 1)} (today)`);
  assert.equal(withDaysLeft(at(-1), NOW), `${at(-1)} (expired)`);
  assert.equal(withDaysLeft("not a date", NOW), "not a date", "nothing to add");
});

// ----- tool replies -----

const ADMIN = `adm_${"a".repeat(32)}`;
const IN_12 = () => new Date(Date.now() + 12 * DAY).toISOString();
let expiresAt;

beforeEach(async () => {
  process.env.HOME = await mkdtemp(join(tmpdir(), "mdshare-expiry-"));
  delete process.env.MDSHARE_URL;
  expiresAt = IN_12();
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === "/api/documents") return Response.json({ document_id: "Doc3_dE-9x", admin_key: ADMIN, admin_url: `https://mdshare.live/d/Doc3_dE-9x?key=${ADMIN}`, expires_at: expiresAt }, { status: 201 });
    if (u.pathname.endsWith("/links")) return Response.json({ url: "https://mdshare.live/d/Doc3_dE-9x?key=com_x" }, { status: 201 });
    if (u.pathname.endsWith("/expiry")) return Response.json({ expires_at: JSON.parse(init.body).expires_at });
    return Response.json({ title: "T", content: "# T", content_hash: "h", expires_at: expiresAt });
  };
});

test("upload_markdown, list_my_documents, set_expiry and register_document add expires_in_days", async () => {
  const up = JSON.parse(await handleTool("upload_markdown", { content: "# T" }));
  assert.equal(up.expires_at, expiresAt, "the timestamp stays");
  assert.equal(up.expires_in_days, 12);

  const list = JSON.parse(await handleTool("list_my_documents", {}));
  assert.equal(list.documents[0].expires_at, expiresAt);
  assert.equal(list.documents[0].expires_in_days, 12);

  const set = JSON.parse(await handleTool("set_expiry", { document_id: "Doc3_dE-9x", expires_at: new Date(Date.now() + 3 * DAY).toISOString() }));
  assert.equal(set.expires_in_days, 3);

  const reg = JSON.parse(await handleTool("register_document", { admin_url: `https://mdshare.live/d/Doc3_dE-9x?key=${ADMIN}` }));
  assert.equal(reg.expires_in_days, 12);
});

test("no expiry gives expires_in_days: null", async () => {
  expiresAt = null;
  const up = JSON.parse(await handleTool("upload_markdown", { content: "# T" }));
  assert.equal(up.expires_at, null);
  assert.equal(up.expires_in_days, null);
  assert.ok("expires_in_days" in up);
});
