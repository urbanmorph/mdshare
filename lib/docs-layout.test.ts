import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOCS_MARKDOWN, docsToc, renderDocsHtml } from "./docs-content.ts";

// /docs uses the width of the screen: section links on the left, then each topic as a row
// with the explanation on the left and its examples on the right (on wide screens).

const html = renderDocsHtml();
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("each h2 starts a section, and every h2 is in one", () => {
  const h2s = [...html.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1]);
  const sections = [...html.matchAll(/<section class="docs-section" aria-labelledby="([^"]+)">\s*<h2 id="([^"]+)"/g)];
  assert.ok(h2s.length > 5);
  assert.equal(sections.length, h2s.length);
  for (const [, label, id] of sections) assert.equal(label, id);
});

test("code examples sit in the example column of their row, and none is lost", () => {
  const preInMarkdown = DOCS_MARKDOWN.match(/^```/gm)!.length / 2;
  const pres = html.match(/<pre>/g)!.length;
  assert.equal(pres, preInMarkdown);
  // Every <pre> follows an opening example column, with no prose column in between.
  const chunks = html.split(/(<div class="docs-(?:prose|example)">)/);
  let column = "";
  for (const chunk of chunks) {
    if (chunk.startsWith('<div class="docs-')) column = chunk;
    else if (chunk.includes("<pre>")) assert.equal(column, '<div class="docs-example">', chunk.slice(0, 80));
  }
});

test("a row has the example class only when it has examples", () => {
  const rows = html.split('<div class="docs-row').slice(1);
  assert.ok(rows.length > 10);
  for (const row of rows) {
    const body = row.split('<div class="docs-row')[0];
    const hasExample = body.includes('<div class="docs-example">');
    assert.equal(row.startsWith(" has-example"), hasExample, row.slice(0, 120));
  }
});

test("the horizontal rules between sections are gone (sections have their own line)", () => {
  assert.doesNotMatch(html, /<hr>/);
});

test("the section links list every h2, in order, with the same ids", () => {
  const ids = [...html.matchAll(/<h2 id="([^"]+)">([^<]*)</g)].map((m) => ({ id: m[1], text: m[2] }));
  assert.deepEqual(docsToc(), ids);
});

test("the docs page is wide and shows the section links", () => {
  const page = read("src/pages/docs/index.astro");
  assert.match(page, /<ContentPage[^>]*\swidth="wide"/);
  assert.match(page, /<PageToc items=\{docsToc\(\)\}/);
});

test("the privacy page is wide and its section links match its h2 ids", () => {
  const page = read("src/pages/privacy.astro");
  assert.match(page, /<ContentPage[^>]*\swidth="wide"/);
  const ids = [...page.matchAll(/<h2 id="([^"]+)">/g)].map((m) => m[1]);
  const toc = [...page.matchAll(/\{ id: "([^"]+)", text: "/g)].map((m) => m[1]);
  assert.ok(ids.length > 5);
  assert.deepEqual(toc, ids);
});

test("the section links are a labelled nav: a column from 1024 px, a tap-to-open menu below, 24 px targets", () => {
  const toc = read("src/components/PageToc.astro");
  assert.match(toc, /<nav aria-label="On this page" class="hidden lg:block/);
  assert.match(toc, /<details class="lg:hidden/);
  assert.doesNotMatch(toc, /<script[\s>]/);
  // tap: 24 px for a mouse, 44 px for a finger
  assert.match(read("src/components/TocLinks.astro"), /class="tap /);
});

test("a short label such as Response: moves with the code block it introduces", () => {
  const html = renderDocsHtml("## A\n\n### B\n\nSome text.\n\n**Response:**\n\n```json\n{}\n```\n");
  const [prose, example] = html.split('<div class="docs-example">');
  assert.doesNotMatch(prose, /Response:/);
  assert.match(example, /Response:[^]*<pre>/);
  assert.match(prose, /Some text\./);
});
