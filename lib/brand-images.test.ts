import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { buildCardSvg } from "./og-image.ts";

// The icons and preview images use the orange theme. Their templates live in scripts/brand/
// (not public/, which would publish them); the PNGs are screenshots of those templates.

const file = (p: string) => new URL(`../${p}`, import.meta.url);
const read = (p: string) => readFileSync(file(p));

/** Width, height and the first pixel (RGB or RGBA) of a PNG. The first pixel is stored as is
 *  under every PNG filter, because it has no left or upper neighbour. */
function png(p: string) {
  const b = read(p);
  assert.equal(b.subarray(1, 4).toString(), "PNG", p);
  const width = b.readUInt32BE(16), height = b.readUInt32BE(20), colorType = b[25];
  const idat: Buffer[] = [];
  for (let at = 8; at < b.length; ) {
    const len = b.readUInt32BE(at), type = b.subarray(at + 4, at + 8).toString();
    if (type === "IDAT") idat.push(b.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const channels = colorType === 6 ? 4 : 3;
  return { width, height, first: [...raw.subarray(1, 1 + channels)] };
}

const DARK = [12, 12, 10]; // #0C0C0A, the orange theme's background

test("the preview images are 1200 x 630 on the theme's background", () => {
  for (const p of ["public/og.png", "public/og-agent-rooms.png"]) {
    const i = png(p);
    assert.deepEqual([i.width, i.height], [1200, 630], p);
    assert.deepEqual(i.first.slice(0, 3), DARK, p);
  }
});

test("the icons have the right sizes; the Apple icon is a full square, the others have round corners", () => {
  const apple = png("public/apple-touch-icon.png");
  assert.deepEqual([apple.width, apple.height], [180, 180]);
  assert.deepEqual(apple.first.slice(0, 3), DARK, "iOS rounds the corners itself");
  for (const [p, size] of [["public/favicon-48.png", 48], ["public/favicon-192.png", 192], ["public/favicon-512.png", 512]] as const) {
    const i = png(p);
    assert.deepEqual([i.width, i.height], [size, size], p);
    assert.equal(i.first[3], 0, `${p}: a transparent corner`);
  }
});

test("the icons are an orange m on the dark tile", () => {
  const icon = read("scripts/brand/icon.html").toString();
  assert.match(icon, /<span class="m">m<\/span>/);
  assert.match(icon, /\.m \{[^}]*color: #FF8A3D/);
  assert.match(icon, /\.tile \{[^}]*background: #0C0C0A/);
});

test("favicon.ico holds 16 and 32 px images", () => {
  const ico = read("public/favicon.ico");
  assert.equal(ico.readUInt16LE(2), 1, "an icon file");
  const count = ico.readUInt16LE(4);
  const sizes = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256).sort((a, b) => a - b);
  assert.deepEqual(sizes, [16, 32]);
  for (let i = 0; i < count; i++) {
    const offset = ico.readUInt32LE(6 + i * 16 + 12);
    assert.equal(ico.subarray(offset + 1, offset + 4).toString(), "PNG", "each image is a PNG");
  }
});

test("logo.svg uses the orange theme", () => {
  const svg = read("public/logo.svg").toString();
  assert.match(svg, /#0C0C0A/);
  assert.match(svg, /#FF8A3D/);
  assert.doesNotMatch(svg, /#818CF8|#0A0A0A"/i);
});

test("each document's preview card uses the orange theme", () => {
  const svg = buildCardSvg({ lines: ["Hello"], titleFamily: "Noto Sans", dir: "ltr", script: "latin" });
  assert.match(svg, /<rect width="1200" height="630" fill="#0C0C0A"\/>/);
  assert.match(svg, /fill="#FF8A3D"/);
  assert.match(svg, /<tspan[^>]*>md<\/tspan><tspan[^>]*fill="#FF8A3D"[^>]*>share<\/tspan>/, "the wordmark is md + orange share");
  assert.doesNotMatch(svg, /#0a0a0a|#a3a3a3|#737373/);
});

test("the templates are not published, and the agent rooms page has its own preview image", () => {
  assert.ok(!existsSync(file("public/og.html")), "public/og.html was served at /og.html");
  for (const t of ["og.html", "og-agent-rooms.html", "icon.html"]) assert.ok(existsSync(file(`scripts/brand/${t}`)), t);
  const rooms = read("src/pages/agent-rooms.astro").toString();
  assert.match(rooms, /ogImage="https:\/\/mdshare\.live\/og-agent-rooms\.png"/);
});

test("the icon and preview links carry a version, so caches fetch the new images", () => {
  const layout = read("src/layouts/Layout.astro").toString();
  assert.match(layout, /`\$\{siteUrl\}\/og\.png\?v=\d+`/);
  for (const f of ["favicon.ico", "favicon-48.png", "favicon-192.png", "favicon-512.png", "apple-touch-icon.png"]) {
    assert.match(layout, new RegExp(`href="/${f.replace(".", "\\.")}\\?v=\\d+"`), f);
  }
});
