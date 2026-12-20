import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PHOTOS, photoSources } from "../../lib/photos.ts";

// The site's photos: one component gives each the right files, sizes and text.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const PHOTO = read("src/components/Photo.astro");

test("every photo has its files: avif and webp at both widths, and a jpg at the larger one", () => {
  for (const [name, p] of Object.entries(PHOTOS)) {
    assert.equal(p.widths.length, 2, name);
    for (const w of p.widths) for (const ext of ["avif", "webp"]) assert.ok(existsSync(resolve(ROOT, `public/img/people/${name}-${w}.${ext}`)), `${name}-${w}.${ext}`);
    assert.ok(existsSync(resolve(ROOT, `public/img/people/${name}-${p.widths[1]}.jpg`)), `${name} jpg`);
    assert.ok(p.alt.length > 20 && !/^(image|photo|picture) of/i.test(p.alt), `${name}: alt says what is in it`);
  }
});

test("a photo's sources: srcset with both widths, the jpg as the fallback, width and height from its shape", () => {
  const s = photoSources("asha-desk");
  assert.equal(s.avif, "/img/people/asha-desk-448.avif 448w, /img/people/asha-desk-896.avif 896w");
  assert.equal(s.webp, "/img/people/asha-desk-448.webp 448w, /img/people/asha-desk-896.webp 896w");
  assert.equal(s.src, "/img/people/asha-desk-896.jpg");
  assert.deepEqual([s.width, s.height], [896, 1120], "4:5");
  assert.deepEqual([photoSources("page-notes").width, photoSources("page-notes").height], [1344, 896], "3:2");
});

test("Photo.astro is a <picture>: avif, then webp, then the img with size, alt, lazy loading and async decoding", () => {
  assert.match(PHOTO, /<picture[\s>]/);
  const avif = PHOTO.indexOf('type="image/avif"');
  const webp = PHOTO.indexOf('type="image/webp"');
  const img = PHOTO.indexOf("<img");
  assert.ok(avif > 0 && avif < webp && webp < img, "the browser takes the first type it knows");
  assert.equal(PHOTO.match(/srcset=\{/g)?.length, 2);
  assert.equal(PHOTO.match(/sizes=\{sizes\}/g)?.length, 2);
  for (const attr of ["src={s.src}", "width={s.width}", "height={s.height}", "alt={alt", 'decoding="async"']) assert.ok(PHOTO.includes(attr), attr);
  assert.match(PHOTO, /loading=\{eager \? "eager" : "lazy"\}/, "lazy unless it is in the first screen");
  assert.doesNotMatch(PHOTO, /<script/, "no script");
});

test("the first photo of a page can be fetched first (fetchpriority); the default is unchanged", () => {
  assert.match(PHOTO, /priority\?: boolean;/);
  assert.match(PHOTO, /fetchpriority=\{priority \? "high" : undefined\}/);
  const index = read("src/pages/index.astro"), rooms = read("src/pages/agent-rooms.astro");
  // Asha is the phone's largest image; the other two stay eager, as on a desktop all three are in the first screen
  assert.match(index, /<Photo name="asha-desk" sizes=\{PORTRAIT\} eager priority \/>/);
  assert.match(index, /<Photo name="daniel-workshop" sizes=\{PORTRAIT\} eager \/>/);
  assert.match(index, /<Photo name="helen-kitchen" sizes=\{PORTRAIT\} eager \/>/);
  assert.match(rooms, /<Photo name="daniel-workshop" sizes=\{HERO_PHOTO\} eager priority \/>/);
  for (const page of [index, rooms]) assert.equal(page.match(/<Photo [^>]*\bpriority\b/g)?.length, 1, "one per page");
});

test("sizes says how wide each photo shows: the three portraits share one row from 660 px", () => {
  const index = read("src/pages/index.astro"), rooms = read("src/pages/agent-rooms.astro");
  // the page is 1240 px at most with 40 px padding each side from 640 px (20 px below), and the portraits have 20 px gaps
  assert.match(index, /<div class="grid gap-5 min-\[660px\]:grid-cols-3">\s*<figure class=\{FIGURE\}>/, "one row of three from 660 px");
  assert.match(index, /const PORTRAIT = "\(min-width: 1240px\) 374px, \(min-width: 660px\) calc\(\(100vw - 120px\) \/ 3\), calc\(100vw - 40px\)";/);
  assert.doesNotMatch(index, /flex-\[1_1_300px\]/, "no flex basis that lets the third portrait take a row of its own");
  // the /agent-rooms photo is at most 420 px wide; below 460 px it is the page's width less its 20 px padding
  assert.match(rooms, /const HERO_PHOTO = "\(min-width: 460px\) 420px, calc\(100vw - 40px\)";/);
});
