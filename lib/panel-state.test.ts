import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initialPanel, openCommentCount } from "./panel-state.ts";

const base = { isNew: false, saved: null, isAdmin: true, canComment: true, wide: true };

test("a wide screen reopens the panel you left open; a phone never opens it by itself", () => {
  assert.equal(initialPanel({ ...base, saved: "comments" }), "comments");
  assert.equal(initialPanel({ ...base, saved: "links" }), "links");
  assert.equal(initialPanel({ ...base, saved: "comments", wide: false }), null, "the drawer would cover the document");
  assert.equal(initialPanel({ ...base, saved: "links", isAdmin: false }), null, "only an admin has Share links");
  assert.equal(initialPanel({ ...base, saved: "comments", canComment: false }), null);
  assert.equal(initialPanel({ ...base, isNew: true, wide: false }), "links", "a new document shows its links, even on a phone");
});

test("the Comments button counts open comments, like the panel", () => {
  const c = (resolved: boolean) => ({ resolved });
  assert.equal(openCommentCount([c(false), c(true), c(false)]), 2);
  assert.equal(openCommentCount([c(true), c(true)]), 0);
});

test("the page and the panel use these; the phone drawer is a modal", () => {
  const view = readFileSync(new URL("../src/components/DocumentView.tsx", import.meta.url), "utf8");
  assert.match(view, /commentCount=\{openCommentCount\(comments\)\}/);
  assert.match(view, /initialPanel\(\{/);
  assert.match(view, /useDialog<HTMLDivElement>\(openPanel !== null, \(\) => setOpenPanel\(null\), \{ trap: !wide \}\)/);
  const sidebar = readFileSync(new URL("../components/editor/comment-sidebar.tsx", import.meta.url), "utf8");
  assert.match(sidebar, /Comments \(\{openCommentCount\(comments\)\}\)/);
});
