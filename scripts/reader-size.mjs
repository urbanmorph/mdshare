// The JavaScript a reader downloads before a shared document shows: the DocumentView island,
// Astro's React renderer (client.*.js), and every chunk they import statically, gzip-compressed.
// Run after `astro build`.
// Usage: node scripts/reader-size.mjs [--max-kb N]   (exits 1 when over N)
import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const DIR = "dist/_astro";
const files = readdirSync(DIR);
const entries = files.filter((f) => /^DocumentView\.[\w-]+\.js$/.test(f));
if (!entries.length) {
  console.error("No DocumentView chunk in dist/_astro. Run astro build first.");
  process.exit(2);
}

/** The chunk and everything it imports statically (import ... from "./x.js"); not import(). */
function staticClosure(start) {
  const seen = new Set();
  const visit = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    const src = readFileSync(join(DIR, f), "utf8");
    for (const m of src.matchAll(/(?:^|[;}\n])\s*import\s*(?:[\w*{}\s,$]+from\s*)?["']\.\/([^"']+\.js)["']/g)) visit(m[1]);
  };
  visit(start);
  return [...seen];
}

const renderer = files.find((f) => /^client\.[\w-]+\.js$/.test(f));
const chunks = [...new Set([...entries.flatMap(staticClosure), ...(renderer ? staticClosure(renderer) : [])])];
const sizes = chunks.map((f) => [f, gzipSync(readFileSync(join(DIR, f))).length]);
const total = sizes.reduce((sum, [, n]) => sum + n, 0);
for (const [f, n] of sizes.sort((a, b) => b[1] - a[1])) console.log(`${(n / 1024).toFixed(1).padStart(7)} KB  ${f}`);
console.log(`${(total / 1024).toFixed(1).padStart(7)} KB  total for a reader (gzip)`);

const flag = process.argv.indexOf("--max-kb");
if (flag > 0) {
  const max = Number(process.argv[flag + 1]);
  if (total / 1024 > max) {
    console.error(`Over the limit: ${(total / 1024).toFixed(1)} KB > ${max} KB. Keep the parser and the editor lazy.`);
    process.exit(1);
  }
}
