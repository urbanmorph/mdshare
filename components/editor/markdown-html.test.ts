import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownToHtml } from "./markdown-html.ts";

test("an image that can't show becomes a box saying why, not a broken image", () => {
  const html = markdownToHtml("![x](./local.png)")!;
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<span class="image-missing">Image not shown: “x”\. It points to a file on the uploader's computer \(\.\/local\.png\)/);
});

test("a web image stays an image", () => {
  assert.match(markdownToHtml("![x](https://example.com/a.png)")!, /<img src="https:\/\/example\.com\/a\.png" alt="x">/);
});

test("the box's text is escaped (a description can't add HTML)", () => {
  const html = markdownToHtml('![<b onmouseover=alert(1)>hi](./a.png)')!;
  assert.doesNotMatch(html, /<b /);
  assert.match(html, /&#x3C;b onmouseover|&lt;b onmouseover/);
});

test("an image the sanitizer removed (#) says mdshare doesn't store images", () => {
  assert.match(markdownToHtml("![chart](#)")!, /doesn't store images/);
});
