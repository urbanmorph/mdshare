import { test } from "node:test";
import assert from "node:assert/strict";
import { imageProblem, loadFailure } from "./image-problem.ts";

test("images that can show: https and protocol-relative", () => {
  assert.equal(imageProblem("https://example.com/a.png"), null);
  assert.equal(imageProblem("//cdn.example.com/a.png"), null);
});

test("a local path: a file on the uploader's computer", () => {
  for (const src of ["./local.png", "local.png", "../img/a.png", "/Users/me/a.png", "C:\\pics\\a.png", "file:///Users/me/a.png"]) {
    assert.match(imageProblem(src)!, /file on the uploader's computer/, src);
  }
  assert.match(imageProblem("./local.png")!, /\(\.\/local\.png\)/, "names the path");
});

test("removed by mdshare (embedded or unsafe): mdshare doesn't store images", () => {
  for (const src of ["#", "", undefined, null]) {
    assert.match(imageProblem(src as string)!, /doesn't store images/, String(src));
  }
});

test("http: blocked, needs https", () => {
  assert.match(imageProblem("http://example.com/a.png")!, /http:\/\/.*https:\/\//);
});

test("a web image that failed to load names its site", () => {
  assert.equal(loadFailure("https://img.example.com/a.png"), "It couldn't be loaded from img.example.com.");
  assert.equal(loadFailure("not a url"), "It couldn't be loaded.");
});

test("the box's words: the description (if any), then why", async () => {
  const { missingText } = await import("./image-problem.ts");
  assert.equal(missingText("x", "Why."), "Image not shown: “x”. Why.");
  assert.equal(missingText("", "Why."), "Image not shown. Why.");
});

test("a path on this site (/favicon.svg) can show; a home-folder path is still the uploader's computer", () => {
  assert.equal(imageProblem("/favicon.svg"), null);
  assert.equal(imageProblem("/d/abc/og.png"), null);
  for (const src of ["/Users/me/a.png", "/home/me/a.png", "/tmp/a.png", "/private/var/a.png", "/var/folders/a.png", "/mnt/c/a.png"]) {
    assert.match(imageProblem(src)!, /uploader's computer/, src);
  }
});
