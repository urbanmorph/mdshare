import { test, after } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://mdshare.live/d/x" });
const { missingBox, boxFailedImages } = await import("./image-box.ts");
after(() => GlobalRegistrator.unregister());

test("the box is a span with the text set as text (never HTML)", () => {
  const box = missingBox("<b>x</b>", "Why.");
  assert.equal(box.tagName, "SPAN");
  assert.equal(box.className, "image-missing");
  assert.equal(box.textContent, "Image not shown: “<b>x</b>”. Why.");
  assert.equal(box.querySelector("b"), null);
});

test("a web image that fails to load is replaced by a box naming its site; stopping the listener stops it", () => {
  const root = document.createElement("div");
  root.innerHTML = '<p><img src="https://img.example.com/a.png" alt="chart"><img src="https://b.example.com/b.png" alt="b"></p>';
  const stop = boxFailedImages(root);
  root.querySelectorAll("img")[0].dispatchEvent(new Event("error"));
  assert.equal(root.querySelector(".image-missing")?.textContent, "Image not shown: “chart”. It couldn't be loaded from img.example.com.");
  stop();
  root.querySelector("img")!.dispatchEvent(new Event("error"));
  assert.equal(root.querySelectorAll(".image-missing").length, 1);
});

test("a site path that fails names the site it was resolved against", () => {
  const root = document.createElement("div");
  root.innerHTML = '<img src="/missing.svg" alt="logo">';
  boxFailedImages(root);
  root.querySelector("img")!.dispatchEvent(new Event("error"));
  assert.match(root.querySelector(".image-missing")!.textContent!, /couldn't be loaded from mdshare\.live\.$/);
});
