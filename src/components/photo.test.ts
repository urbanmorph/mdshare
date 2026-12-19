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
