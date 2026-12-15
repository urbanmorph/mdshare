// The content sanitizer (lib/sanitize.ts): stored markdown must carry no script URLs, whichever
// markdown form a link takes, because it is served raw (text/markdown, MCP, plugins).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeMarkdown } from "./sanitize.ts";

const BAD = ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)"];

test("inline links and images with script URLs are neutralised", async () => {
  for (const url of BAD) {
    assert.doesNotMatch(await sanitizeMarkdown(`[x](${url})`), /javascript|vbscript|data:/i, url);
    assert.doesNotMatch(await sanitizeMarkdown(`![x](${url})`), /javascript|vbscript|data:/i, url);
  }
});

test("reference definitions with script URLs are neutralised too", async () => {
  for (const url of BAD) {
    for (const md of [`[x][r]\n\n[r]: ${url}`, `![x][r]\n\n[r]: ${url}`, `[x][r]\n\n   [R]: ${url} "title"`]) {
      const out = await sanitizeMarkdown(md);
      assert.doesNotMatch(out, /javascript|vbscript|data:/i, `${JSON.stringify(md)} -> ${JSON.stringify(out)}`);
    }
  }
});

test("safe links of every form are kept", async () => {
  for (const url of ["https://example.com/a", "/docs", "#top", "mailto:a@example.com"]) {
    assert.match(await sanitizeMarkdown(`[x](${url})`), new RegExp(url.replace(/[.?/]/g, "\\$&")));
    assert.match(await sanitizeMarkdown(`[x][r]\n\n[r]: ${url}`), new RegExp(url.replace(/[.?/]/g, "\\$&")));
  }
});

test("script URLs are neutralised however deeply the link or definition is nested", async () => {
  const deep = (n: number, line: string) => "> ".repeat(n) + line;
  for (const n of [19, 21, 30]) {
    const md = `${deep(n, "[x][r] [y](javascript:alert(2))")}\n\n${deep(n, "[r]: javascript:alert(1)")}`;
    const out = await sanitizeMarkdown(md);
    assert.doesNotMatch(out, /javascript/i, `depth ${n}: ${JSON.stringify(out.slice(-120))}`);
  }
  const list = "- ".repeat(12) + "[r]: javascript:alert(1)";
  assert.doesNotMatch(await sanitizeMarkdown(`[x][r]\n\n${list}`), /javascript/i, "nested lists");
});

test("raw HTML is stripped however deeply it is nested", async () => {
  for (const n of [19, 20, 21, 30]) {
    // block HTML on its own line: at n = 20 it sits exactly at the depth limit
    const out = await sanitizeMarkdown("> ".repeat(n) + "<div onclick=alert(1)><script>alert(1)</script></div>\n\n" + "> ".repeat(n) + "<img src=x onerror=alert(1)>");
    assert.doesNotMatch(out, /<script|onerror|onclick/i, `depth ${n}: ${JSON.stringify(out.slice(-80))}`);
  }
});

test("images it can't show are counted, so the API can tell the uploader (mdshare keeps images only as links)", async () => {
  const { sanitizeMarkdownReport, imageNote } = await import("./sanitize.ts");
  const md = [
    "![ok](https://example.com/a.png)",
    "![http, blocked by the CSP](http://example.com/b.png)",
    "![embedded](data:image/png;base64,AAAA)",
    "![local](./img/chart.png)",
    "![file](file:///Users/me/x.png)",
    '<img src="https://example.com/c.png">',
  ].join("\n\n");
  const r = await sanitizeMarkdownReport(md);
  assert.equal(r.imagesNotShown, 5);
  assert.match(r.content, /!\[ok\]\(https:\/\/example\.com\/a\.png\)/);
  assert.equal((await sanitizeMarkdownReport("![a](https://x.io/a.png) text")).imagesNotShown, 0);
  assert.equal(imageNote(0), undefined);
  assert.match(imageNote(4)!, /4 images can't be shown.*https:\/\//s);
  assert.match(imageNote(1)!, /^1 image can't be shown/);
});

test("image counting: protocol-relative shows; http (blocked by the CSP) and reference images that resolve to a bad URL don't", async () => {
  const { sanitizeMarkdownReport } = await import("./sanitize.ts");
  const count = async (md: string) => (await sanitizeMarkdownReport(md)).imagesNotShown;
  assert.equal(await count("![logo](//cdn.example.com/logo.png)"), 0);
  assert.equal(await count("![old](http://example.com/b.png)"), 1);
  assert.equal(await count("![chart][c]\n\n[c]: data:image/png;base64,AAAA"), 1);
  assert.equal(await count("![a][c] and ![b][c]\n\n[c]: ./chart.png"), 2);
  assert.equal(await count("![chart][c]\n\n[c]: https://example.com/c.png"), 0);
  assert.equal(await count("a [link][c]\n\n[c]: ./doc.md"), 0, "a reference link isn't an image");
});

test("image counting follows the same rule as the reader's box (a site path shows)", async () => {
  const { sanitizeMarkdownReport } = await import("./sanitize.ts");
  assert.equal((await sanitizeMarkdownReport("![logo](/favicon.svg)")).imagesNotShown, 0);
  assert.equal((await sanitizeMarkdownReport("![me](/Users/me/a.png)")).imagesNotShown, 1);
});

// A raw HTML block between paragraphs used to become an empty text node at the top level; the
// markdown writer then joined the whole document into one paragraph ("# A", "B", "<!-- x -->", "C"
// became "# ABC"). Every upload and save runs this, so the structure was lost on save.
test("removing a raw HTML block keeps the rest of the document's blocks", async () => {
  const blocks = ["<!-- a note -->", "<div>x</div>", "<script>alert(1)</script>", "<style>p{}</style>", "<iframe src=x></iframe>", '<p onclick="x">hi</p>'];
  for (const html of blocks) {
    const out = await sanitizeMarkdown(`# Title\n\nFirst paragraph.\n\n${html}\n\n- item one\n- item two\n\nLast paragraph.\n`);
    assert.equal(out, "# Title\n\nFirst paragraph.\n\n* item one\n* item two\n\nLast paragraph.\n", html);
  }
});

test("raw HTML inside a paragraph is removed and the paragraph stays one paragraph", async () => {
  assert.equal(await sanitizeMarkdown("# A\n\nSome <b>bold</b> text.\n\nNext.\n"), "# A\n\nSome bold text.\n\nNext.\n");
});

test("a details block keeps the markdown inside it", async () => {
  const out = await sanitizeMarkdown("# A\n\n<details><summary>More</summary>\n\nHidden **text**.\n\n</details>\n\nAfter.\n");
  assert.equal(out, "# A\n\nHidden **text**.\n\nAfter.\n");
});
