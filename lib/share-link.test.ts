import { test } from "node:test";
import assert from "node:assert/strict";
import { shareLinkFor, shareLabelFor } from "./share-link.ts";

// "Share" in the document's More menu must never hand out the admin key: an admin link gives full
// control (edit, revoke links, delete). Other links share themselves, and the menu says which.

test("an admin link is never shared", () => {
  assert.equal(shareLinkFor("https://mdshare.live/d/abc123?key=adm_SECRET", "admin"), null);
});

test("other links share the document and their own key, nothing else", () => {
  assert.equal(shareLinkFor("https://mdshare.live/d/abc123?key=edt_X&new=1#top", "edit"), "https://mdshare.live/d/abc123?key=edt_X");
  assert.equal(shareLinkFor("https://mdshare.live/d/abc123?key=viw_Y", "view"), "https://mdshare.live/d/abc123?key=viw_Y");
});

test("an admin key is never shared, whatever the page says; nor a page without a key", () => {
  assert.equal(shareLinkFor("https://mdshare.live/d/abc123?key=adm_SECRET", "view"), null);
  assert.equal(shareLinkFor("https://mdshare.live/d/abc123", "view"), null);
});

test("the stored permission counts, not the prefix: a view link changed to edit still shares itself", () => {
  // an admin can change a share link's permission (PATCH /api/links/:id); its key keeps its prefix
  assert.equal(shareLinkFor("https://mdshare.live/d/abc123?key=viw_Y", "edit"), "https://mdshare.live/d/abc123?key=viw_Y");
  assert.equal(shareLabelFor("edit"), "Share this edit link");
});

test("the menu says what the shared link gives", () => {
  assert.equal(shareLabelFor("admin"), "Share links…");
  assert.equal(shareLabelFor("edit"), "Share this edit link");
  assert.equal(shareLabelFor("comment"), "Share this comment link");
  assert.equal(shareLabelFor("view"), "Share this view link");
});
