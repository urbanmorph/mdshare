// Builds public/favicon.ico from two PNG screenshots of icon.html (16 and 32 px).
// Usage: node scripts/brand/make-ico.mjs <icon-16.png> <icon-32.png>
// An .ico can hold PNG images directly: a 6-byte header, one 16-byte entry per image, the PNGs.
import { readFileSync, writeFileSync } from "node:fs";

const pngs = process.argv.slice(2).map((p) => readFileSync(p));
if (pngs.length === 0) {
  console.error("Usage: node scripts/brand/make-ico.mjs <icon-16.png> <icon-32.png>");
  process.exit(2);
}
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // 1 = icon
header.writeUInt16LE(pngs.length, 4);
let offset = 6 + 16 * pngs.length;
const entries = pngs.map((png) => {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const e = Buffer.alloc(16);
  e[0] = width >= 256 ? 0 : width;
  e[1] = height >= 256 ? 0 : height;
  e.writeUInt16LE(1, 4); // colour planes
  e.writeUInt16LE(32, 6); // bits per pixel
  e.writeUInt32LE(png.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += png.length;
  return e;
});
writeFileSync("public/favicon.ico", Buffer.concat([header, ...entries, ...pngs]));
console.log(`public/favicon.ico: ${pngs.length} images, ${offset} bytes`);
