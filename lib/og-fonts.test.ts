// The share card's fonts come from mdshare's own static files, never from a font service: a
// font service would see each document's title (it used to: Google Fonts, with the title as `text=`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadOgFont, hasOgFont, OG_FONT_FILES, fontCacheSize } from "./og-fonts.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const asset = (calls: string[], fail = false) => async (path: string) => {
  calls.push(path);
  return fail ? new Response("nope", { status: 404 }) : new Response(new Uint8Array([1, 2, 3]));
};

test("every card font is a file we host, with its licence", () => {
  for (const [family, path] of Object.entries(OG_FONT_FILES)) {
    assert.match(path, /^\/fonts\/og\/[A-Za-z]+-Bold\.ttf$/, family);
    assert.ok(existsSync(join(ROOT, "public", path)), `${family}: ${path}`);
  }
  assert.ok(existsSync(join(ROOT, "public/fonts/og/OFL.txt")), "the Noto fonts' licence ships with them");
  // the scripts lib/detect-script.ts names, except Chinese, Japanese and Korean (too large to host)
  assert.deepEqual(Object.keys(OG_FONT_FILES).sort(), ["Noto Naskh Arabic", "Noto Sans", "Noto Sans Devanagari", "Noto Sans Hebrew", "Noto Sans Thai"]);
});

test("a font is read from our own assets once, then served from memory", async () => {
  const calls: string[] = [];
  assert.deepEqual(await loadOgFont("Noto Sans Thai", asset(calls)), new Uint8Array([1, 2, 3]));
  await loadOgFont("Noto Sans Thai", asset(calls));
  assert.deepEqual(calls, ["/fonts/og/NotoSansThai-Bold.ttf"]);
  assert.ok(fontCacheSize() >= 1);
});

test("Chinese, Japanese and Korean have no card font: the page uses the standard card", async () => {
  const calls: string[] = [];
  for (const family of ["Noto Sans JP", "Noto Sans KR", "Noto Sans SC"]) {
    assert.equal(hasOgFont(family), false, family);
    assert.equal(await loadOgFont(family, asset(calls)), null, family);
  }
  assert.deepEqual(calls, [], "nothing is fetched for them");
});

test("a missing asset gives null, and the card falls back", async () => {
  assert.equal(await loadOgFont("Noto Sans Hebrew", asset([], true)), null);
});

test("no code asks a font service for anything", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|astro|js|mjs)$/.test(n) && !n.endsWith(".test.ts") ? [p] : [];
    });
  for (const f of [...files(join(ROOT, "src")), ...files(join(ROOT, "lib")), ...files(join(ROOT, "components"))]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /fonts\.googleapis\.com|fonts\.gstatic\.com/, f);
  }
  const card = readFileSync(join(ROOT, "src/pages/d/[id]/og.png.ts"), "utf8");
  assert.match(card, /hasOgFont\(titleFamily\)/, "a title in a script we can't draw gets the standard card");
});
