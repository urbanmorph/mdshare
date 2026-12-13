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
