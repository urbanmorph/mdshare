import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocsHtml } from "../../lib/docs-content.ts";

// The long content pages use the screen's width: a title with its introduction beside it
// (PageHero), then topics as cards in grids (Card). These tests read the source.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");

// Not agent-rooms: it has its own sections (figures, cards, the story along the line) and a FAQ that opens per question.
const CARD_PAGES = ["about", "convert-and-share-markdown", "share-markdown-with-ai"].map(
  (p) => `src/pages/${p}.astro`,
);
const WIDE_PAGES = [...CARD_PAGES, "src/pages/docs/index.astro", "src/pages/privacy.astro"];

test("the long content pages use the wide layout", () => {
  for (const file of WIDE_PAGES) assert.match(read(file), /<ContentPage[^>]*\swidth="wide"/, file);
});

test("the card pages open with PageHero, which gives their only h1", () => {
  for (const file of CARD_PAGES) {
    const src = read(file);
    assert.match(src, /<PageHero title="[^"]+">/, file);
    assert.doesNotMatch(src, /<h1[\s>]/, `${file}: the h1 comes from PageHero`);
  }
  assert.equal(read("src/components/PageHero.astro").match(/<h1[\s>]/g)?.length, 1);
});

test("the card pages show topics and FAQs as cards, with no rules between them", () => {
  for (const file of CARD_PAGES) {
    const src = read(file);
    assert.ok((src.match(/<Card[\s>]/g) ?? []).length >= 4, `${file}: cards`);
    assert.doesNotMatch(src, /<hr\s*\/?>/, `${file}: a card has its own border`);
    if (src.includes("faqs.map(")) assert.match(src, /faqs\.map\(\(f\) => \(\s*<Card>/, `${file}: FAQ cards`);
  }
});

test("a card can shrink, so long code scrolls inside it and not the page", () => {
  const card = read("src/components/Card.astro");
  assert.match(card, /\bmin-w-0\b/);
  assert.doesNotMatch(card, /<script[\s>]/);
});

// Every link to a section (/page#id) in the site source must find that id on the page.
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|astro)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

test("every link to a section of a page finds that section", () => {
  const docsHtml = renderDocsHtml();
  const idsOf = (path: string): string | null => {
    if (path === "/docs") return docsHtml;
    const file = [`src/pages${path}.astro`, `src/pages${path}/index.astro`].find((f) => existsSync(resolve(ROOT, f)));
    return file ? read(file) : null;
  };
  const missing: string[] = [];
  let checked = 0;
  for (const file of ["src", "components", "lib"].flatMap((d) => sourceFiles(resolve(ROOT, d)))) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:href=|["'`(])(?:https:\/\/mdshare\.live)?(\/[a-z0-9/-]+)#([a-z0-9-]+)/g)) {
      const page = idsOf(m[1]);
      if (page === null) continue;
      checked++;
      if (!page.includes(`id="${m[2]}"`)) missing.push(`${relative(ROOT, file)}: ${m[1]}#${m[2]}`);
    }
    // Links within the same page.
    if (file.endsWith(".astro")) {
      for (const m of src.matchAll(/href="#([a-z0-9-]+)"/g)) {
        checked++;
        // an id written on the element, or given as data to a component that renders it (<Card id={r.id}>)
        const hasId = src.includes(`id="${m[1]}"`) || (src.includes("id={") && src.includes(`id: "${m[1]}"`));
        if (!hasId) missing.push(`${relative(ROOT, file)}: #${m[1]}`);
      }
    }
  }
  assert.ok(checked >= 10, `found ${checked} section links`);
  assert.deepEqual(missing, []);
});

test("the About story says when each part happened", () => {
  const about = read("src/pages/about.astro");
  // From the git history: the first commit was 2026-04-01; agent rooms shipped 2026-12-12.
  assert.match(about, /<time datetime="2026-04"[^>]*>April 2026<\/time>\s*<h2 id="why"/);
  assert.match(about, /<time datetime="2026-12"[^>]*>December 2026<\/time>\s*<h2 id="agents"/);
});

test("the text pages take the new scale through their shared parts: a big title, topics on lines, not in boxes", () => {
  assert.match(read("src/components/PageHero.astro"), /<h1 class="!m-0 type-display-sm! !text-fg-strong">/);
  const card = read("src/components/Card.astro");
  assert.match(card, /border-t border-line/);
  assert.doesNotMatch(card, /rounded-xl|bg-surface/, "no box");
  const css = read("src/styles/globals.css");
  assert.match(css, /\.prose-docs p \{[^}]*font-size: 1\.0625rem/, "17 px text");
  assert.match(css, /\.prose-docs h1 \{ font-size: clamp\(2\.125rem, 1\.3rem \+ 3\.2vw, 3\.75rem\)/, "the same size as type-display-sm");
});

// Text spans its container. A paragraph, list, heading or quote on a site page gets no
// line-length cap: the page's container, a grid column or a card sets its width. Not the
// document page (src/pages/d/): its reading column is the document's own layout.
const TEXT_TAG = /<(p|ul|ol|li|h[1-4]|blockquote)\b((?:[^>{]|\{[^}]*\})*)>/g;
const LINE_CAP = /\bmax-w-(?:xs|sm|md|lg|xl|[23]xl|prose|\[[^\]]+\])/;
// Kept on purpose, each with its reason. Add one only with the owner's yes.
const KEPT_CAPS: Record<string, string> = {
  "src/pages/new.astro <p": "the centred line under the paste box's title: a centred block, the owner decides",
};

test("text spans its container: no line-length cap on a text block on a site page", () => {
  const files = [
    ...sourceFiles(resolve(ROOT, "src/pages")).filter((f) => f.endsWith(".astro") && !relative(ROOT, f).startsWith("src/pages/d/")),
    ...readdirSync(resolve(ROOT, "src/components")).filter((f) => f.endsWith(".astro")).map((f) => resolve(ROOT, "src/components", f)),
  ];
  const capped: string[] = [];
  for (const file of files) {
    const name = relative(ROOT, file);
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /\bmax-w-prose\b|\bmax-w-\[[^\]]*ch\]|\bw-\[[^\]]*ch\]/, `${name}: a width in characters is a line-length cap`);
    // class={LEAD}: read the constant's classes
    const consts = Object.fromEntries([...src.matchAll(/const (\w+) = "([^"]*)"/g)].map((m) => [m[1], m[2]]));
    for (const m of src.matchAll(TEXT_TAG)) {
      const attrs = m[2].replace(/\{(\w+)\}/g, (all, id: string) => consts[id] ?? all);
      if (LINE_CAP.test(attrs) && !KEPT_CAPS[`${name} <${m[1]}`]) capped.push(`${name}: <${m[1]}${m[2].slice(0, 80)}`);
    }
  }
  assert.ok(files.length >= 20, `read ${files.length} files`);
  assert.deepEqual(capped, []);
  // a wrapper that only holds the text: the closed-room page's title and lines
  assert.doesNotMatch(read("src/pages/r/[id].astro"), /<div class="flex max-w-/);
  // the stylesheet: a max-width on a text element is only for the document's reading column
  const css = read("src/styles/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of css.matchAll(/([^{}]+)\{[^}]*\bmax-width:[^}]*\}/g)) {
    for (const sel of m[1].split(",").map((s) => s.trim())) {
      if (sel.startsWith("@") || sel.startsWith(".doc-prose")) continue;
      assert.doesNotMatch(sel, /(?:^|[\s>+~])(?:p|ul|ol|li|h[1-4]|blockquote)$/, `globals.css: ${sel} caps a text block`);
    }
  }
});
