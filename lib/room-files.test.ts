import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFile, cleanName, FILE_LIMITS } from "./room-files.ts";

// What a room may carry as a file (lib/room-files.ts): checked by what the bytes are, not the name.
// Images, PDF, Word/Excel/PowerPoint without macros, and text and data files. Never programs,
// scripts, pages, SVG, archives, macro files or shortcuts. Photos lose their location data.

const u8 = (...parts: (number[] | string | Uint8Array)[]) => {
  const chunks = parts.map((p) => (typeof p === "string" ? new TextEncoder().encode(p) : p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
};
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const ok = (r: ReturnType<typeof checkFile>) => {
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as Exclude<ReturnType<typeof checkFile>, { error: string }>;
};
const refused = (r: ReturnType<typeof checkFile>, re?: RegExp) => {
  assert.ok("error" in r, "expected a refusal");
  if (re) assert.match((r as { error: string }).error, re);
};

// --- tiny real files
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const chunk = (type: string, data: number[]) => u8(be32(data.length), type, data, [0, 0, 0, 0]);
const png = (...extra: Uint8Array[]) => u8(PNG_SIG, chunk("IHDR", Array(13).fill(1)), ...extra, chunk("IDAT", [1, 2, 3]), chunk("IEND", []));
const jpeg = (...segments: number[][]) => u8([0xff, 0xd8], ...segments.map((s) => Uint8Array.from(s)), [0xff, 0xda, 0, 4, 1, 2], [9, 9, 9], [0xff, 0xd9]);
const app = (marker: number, payload: string) => [0xff, marker, ...be32(payload.length + 2).slice(2), ...new TextEncoder().encode(payload)];

/** A zip with these entry names (stored, empty), enough for the central directory checks. */
function zip(names: string[], unpacked = 10): Uint8Array {
  const local: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const name of names) {
    const n = new TextEncoder().encode(name);
    const loc = u8([0x50, 0x4b, 0x03, 0x04], Array(14).fill(0), le32(0), le32(unpacked), le16(n.length), le16(0), n);
    central.push(u8([0x50, 0x4b, 0x01, 0x02], Array(16).fill(0), le32(0), le32(unpacked), le16(n.length), le16(0), le16(0), Array(8).fill(0), le32(offset), n));
    local.push(loc);
    offset += loc.length;
  }
  const cd = u8(...central);
  const end = u8([0x50, 0x4b, 0x05, 0x06], [0, 0, 0, 0], le16(names.length), le16(names.length), le32(cd.length), le32(offset), le16(0));
  return u8(...local, cd, end);
}
const DOCX = ["[Content_Types].xml", "_rels/.rels", "word/document.xml"];

test("images: PNG, JPEG, WebP, GIF by their bytes, whatever the name says", () => {
  assert.equal(ok(checkFile(png(), "shot.png")).mime, "image/png");
  assert.equal(ok(checkFile(jpeg(), "photo.jpg")).mime, "image/jpeg");
  assert.equal(ok(checkFile(u8("GIF89a", [1, 2, 3]), "a.gif")).mime, "image/gif");
  assert.equal(ok(checkFile(u8("RIFF", le32(12), "WEBP", "VP8 ", le32(0)), "a.webp")).mime, "image/webp");
  // a PNG named .pdf is saved as what it is
  assert.equal(ok(checkFile(png(), "report.pdf")).name, "report.png");
});

test("photos lose their location data: JPEG APP1 (EXIF/XMP) and APP13, PNG eXIf and text chunks", () => {
  const withGps = jpeg(app(0xe0, "JFIF\0"), app(0xe1, "Exif\0\0GPS-HERE"), app(0xed, "Photoshop IPTC"));
  const out = ok(checkFile(withGps, "p.jpg"));
  const text = new TextDecoder("latin1").decode(out.bytes);
  assert.ok(!text.includes("GPS-HERE") && !text.includes("IPTC"));
  assert.ok(text.includes("JFIF"), "the image itself stays");
  assert.equal(out.stripped, true);
  const p = ok(checkFile(png(chunk("eXIf", [...new TextEncoder().encode("GPS")]), chunk("tEXt", [...new TextEncoder().encode("loc")])), "p.png"));
  assert.ok(!new TextDecoder("latin1").decode(p.bytes).includes("eXIf"));
  assert.equal(ok(checkFile(png(), "p.png")).stripped, false);
});

test("PDF: yes, unless it declares scripts, launch actions or attached files (even spelled with #-escapes)", () => {
  assert.equal(ok(checkFile(u8("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF"), "r.pdf")).mime, "application/pdf");
  for (const bad of ["/JavaScript", "/JS (app.alert(1))", "/Launch", "/EmbeddedFiles", "/RichMedia", "/J#61vaScript"]) {
    refused(checkFile(u8(`%PDF-1.7\n1 0 obj << ${bad} >> endobj`), "r.pdf"), /script|launch|attached|PDF/i);
  }
});

test("Word, Excel, PowerPoint: yes; with macros, no; a file that would unpack to a huge size, no", () => {
  assert.equal(ok(checkFile(zip(DOCX), "a.docx")).name, "a.docx");
  assert.equal(ok(checkFile(zip(["[Content_Types].xml", "xl/workbook.xml"]), "b.xlsx")).name, "b.xlsx");
  assert.equal(ok(checkFile(zip(["[Content_Types].xml", "ppt/presentation.xml"]), "c.pptx")).name, "c.pptx");
  refused(checkFile(zip([...DOCX, "word/vbaProject.bin"]), "a.docx"), /macro/i);
  refused(checkFile(zip(DOCX, 200 * 1024 * 1024), "a.docx"), /unpack/i);
  // a plain zip is an archive, not an Office file
  refused(checkFile(zip(["notes.txt", "evil.exe"]), "stuff.zip"), /archive|zip/i);
  refused(checkFile(zip(["notes.txt"]), "fake.docx"));
});

test("text and data: CSV, TSV, JSON, YAML, TXT, Markdown, as long as they are really text", () => {
  for (const name of ["a.csv", "a.tsv", "a.json", "a.yaml", "a.yml", "a.txt", "a.md", "a.markdown"]) ok(checkFile(u8("x,y\n1,2\n"), name));
  refused(checkFile(u8([0x41, 0x00, 0x42]), "a.csv"), /text/i);
  refused(checkFile(u8([0xc3, 0x28]), "a.txt"), /text/i);
});

test("a CSV with cells that start like a formula gets a note, for anyone opening it in Excel", () => {
  const r = ok(checkFile(u8('name,total\nA,=SUM(1)\nB,"=cmd|\' /c calc\'!A1"\nC,-12\nD,+44\nE,@x\n'), "t.csv"));
  assert.match(r.note ?? "", /4 cells start with =, \+, - or @/);
  assert.equal(ok(checkFile(u8("a,b\n1,-2\n"), "ok.csv")).note, undefined, "a negative number is not a formula");
});

test("refused: programs, scripts, pages, SVG, archives, shortcuts, and anything unrecognised", () => {
  refused(checkFile(u8("MZ", Array(60).fill(0)), "setup.exe"), /program/i);
  refused(checkFile(u8([0x7f, 0x45, 0x4c, 0x46], [2, 1, 1]), "tool"), /program/i);
  refused(checkFile(u8([0xcf, 0xfa, 0xed, 0xfe]), "app"), /program/i);
  refused(checkFile(u8("#!/bin/sh\nrm -rf ~\n"), "run.sh"));
  refused(checkFile(u8("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), "logo.svg"));
  refused(checkFile(u8("<html><script>x</script></html>"), "page.html"));
  refused(checkFile(u8("echo hi"), "run.bat"));
  refused(checkFile(u8([0x1f, 0x8b, 8, 0]), "a.tar.gz"));
  refused(checkFile(u8("[InternetShortcut]\nURL=file:///C:/x.exe\n"), "go.url"));
  refused(checkFile(u8("plain words"), "notes.docx"), /isn't/i);
  refused(checkFile(u8([1, 2, 3, 4, 5]), "blob.bin"));
});

test("size limits: 5 MB for most, 10 MB for PDF and Office files; empty files refused", () => {
  assert.equal(FILE_LIMITS.bytes, 5 * 1024 * 1024);
  assert.equal(FILE_LIMITS.documentBytes, 10 * 1024 * 1024);
  refused(checkFile(u8(png(), new Uint8Array(FILE_LIMITS.bytes)), "big.png"), /5 MB/);
  refused(checkFile(new Uint8Array(0), "empty.txt"), /empty/i);
  ok(checkFile(u8("%PDF-1.4\n", new Uint8Array(6 * 1024 * 1024)), "big.pdf"));
});

test("names are cleaned: no folders, no dots in front, no control characters, the extension matches the file", () => {
  assert.equal(cleanName("../../.zshrc", "txt"), "zshrc.txt");
  assert.equal(cleanName("C:\\Users\\me\\Q3 report.pdf", "pdf"), "Q3 report.pdf");
  assert.equal(cleanName("bad\u0000na:me?.csv", "csv"), "bad_na_me_.csv");
  assert.equal(cleanName("", "png"), "file.png");
  assert.equal(cleanName("x".repeat(300) + ".png", "png").length <= 100, true);
  assert.equal(cleanName("photo.JPG", "jpg"), "photo.jpg");
});
