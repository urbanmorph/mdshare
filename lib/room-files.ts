// Files in agent rooms (lib/room.ts): what a room may carry, decided by what the bytes are, never by
// the name alone. Allowed: images (PNG, JPEG, WebP, GIF), PDF, Word/Excel/PowerPoint without
// macros, and text and data files. Never: programs, scripts, web pages, SVG, archives, macro files,
// shortcuts. Photos lose their location data (EXIF, XMP, IPTC) before they're stored. A file lands
// on someone else's machine through their agent, so this is an allowlist: what it doesn't know, it refuses.

export const FILE_LIMITS = {
  /** images and text */
  bytes: 5 * 1024 * 1024,
  /** PDF, Word, Excel, PowerPoint */
  documentBytes: 10 * 1024 * 1024,
  /** what an Office file may unpack to */
  unpackedBytes: 100 * 1024 * 1024,
  zipEntries: 5000,
  nameMax: 100,
} as const;

export const ALLOWED_FILES =
  "images (PNG, JPEG, WebP, GIF), PDF, Word, Excel and PowerPoint files without macros, and text files (CSV, TSV, JSON, YAML, TXT, Markdown)";

const TEXT_EXT = ["csv", "tsv", "json", "yaml", "yml", "txt", "md", "markdown"];
const OFFICE_EXT = ["docx", "xlsx", "pptx"];
const SCRIPT_EXT = ["sh", "bash", "zsh", "bat", "cmd", "ps1", "vbs", "vbe", "js", "mjs", "hta", "reg", "scr", "jar", "py", "rb", "pl", "php", "applescript", "command"];
const PAGE_EXT = ["html", "htm", "xhtml", "svg", "xml", "mht"];
const LINK_EXT = ["url", "lnk", "desktop", "webloc", "inf"];

export type FileKind = "image" | "pdf" | "office" | "text";
export interface CheckedFile {
  name: string;
  ext: string;
  mime: string;
  kind: FileKind;
  /** the bytes to store: photos without their location data */
  bytes: Uint8Array;
  /** whether location or other hidden data was removed */
  stripped: boolean;
  /** something the receiver should know before opening it (a CSV's formula-like cells) */
  note?: string;
}

const MB = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const extOf = (name: string) => /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1].toLowerCase() ?? "";
/** A refusal: what to tell the sender, and a short reason the room's summary counts. */
const fail = (error: string, reason = "type") => ({ error, reason });

/** The file, ready to store, or why it can't go into a room. `name` is the sender's file name. */
export type Refusal = { error: string; reason: string };
export function checkFile(bytes: Uint8Array, name: string): CheckedFile | Refusal {
  if (!bytes.length) return fail("The file is empty.", "empty");
  if (bytes.length > FILE_LIMITS.documentBytes) return fail(`The file is too large: at most ${MB(FILE_LIMITS.bytes)}, or ${MB(FILE_LIMITS.documentBytes)} for a PDF, Word, Excel or PowerPoint file.`, "too_large");
  const given = extOf(name);
  const image = (mime: string, ext: string) => sized({ name: cleanName(name, ext), ext, mime, kind: "image", ...stripImage(bytes, ext) });

  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return image("image/png", "png");
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return image("image/jpeg", "jpg");
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return image("image/gif", "gif");
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return image("image/webp", "webp");
  if (startsWith(bytes, ascii("%PDF-"))) return pdf(bytes, name);
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return office(bytes, name);

  // programs and archives, whatever they're called
  const program = [ascii("MZ"), [0x7f, 0x45, 0x4c, 0x46], [0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]];
  if (program.some((sig) => startsWith(bytes, sig))) return fail("Programs can't be sent in a room: they run code when opened.", "program");
  const archive = [[0x1f, 0x8b], ascii("7z"), ascii("Rar!"), ascii("BZh"), [0xfd, 0x37, 0x7a, 0x58, 0x5a]];
  if (archive.some((sig) => startsWith(bytes, sig))) return fail("Archives can't be sent in a room: they hide what's inside. Send the files themselves.", "archive");

  if (OFFICE_EXT.includes(given)) return fail(`${name} isn't a real Word, Excel or PowerPoint file.`, "not_office");
  if (given === "pdf") return fail(`${name} isn't a real PDF.`, "not_pdf");
  return text(bytes, name, given);
}

function sized(f: CheckedFile): CheckedFile | Refusal {
  const max = f.kind === "pdf" || f.kind === "office" ? FILE_LIMITS.documentBytes : FILE_LIMITS.bytes;
  return f.bytes.length > max ? fail(`The file is too large: at most ${MB(max)} for this kind of file.`, "too_large") : f;
}

function pdf(bytes: Uint8Array, name: string) {
  // names can be written with #-escapes (/J#61vaScript): read them as the PDF reader would
  const body = new TextDecoder("latin1").decode(bytes).replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  if (/\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|XFA)(?![A-Za-z0-9])/.test(body)) {
    return fail("This PDF contains scripts, launch actions or attached files, which can run code when it's opened. Send a PDF without them.", "pdf_active");
  }
  return sized({ name: cleanName(name, "pdf"), ext: "pdf", mime: "application/pdf", kind: "pdf", bytes, stripped: false });
}

const OFFICE: Record<string, { ext: string; mime: string }> = {
  "word/": { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  "xl/": { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  "ppt/": { ext: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
};

/** A Word, Excel or PowerPoint file (a zip): read its directory, never unpack it. */
function office(bytes: Uint8Array, name: string) {
  const entries = zipEntries(bytes);
  if (!entries) return fail("This zip file can't be read.", "archive");
  if (entries.length > FILE_LIMITS.zipEntries || entries.reduce((n, e) => n + e.size, 0) > FILE_LIMITS.unpackedBytes) {
    return fail("This file would unpack to a huge size, so it can't be sent.", "too_large");
  }
  const names = entries.map((e) => e.name);
  const kind = names.includes("[Content_Types].xml") ? Object.keys(OFFICE).find((p) => names.some((n) => n.startsWith(p))) : undefined;
  if (!kind) return fail("Archives (zip files) can't be sent in a room: they hide what's inside. Send the files themselves.", "archive");
  if (names.some((n) => /vbaProject\.bin$|vbaData\.xml$/i.test(n))) {
    return fail("This file contains macros, which can run code when it's opened. Save it without macros (.docx, .xlsx or .pptx) and send that.", "macro");
  }
  const { ext, mime } = OFFICE[kind];
  return sized({ name: cleanName(name, ext), ext, mime, kind: "office", bytes, stripped: false });
}

/** A zip's entries (name, unpacked size) from its central directory, or null if it can't be read. */
function zipEntries(b: Uint8Array): { name: string; size: number }[] | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out: { name: string; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || view.getUint32(at, true) !== 0x02014b50) return null;
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true);
    if (size === 0xffffffff) return null; // zip64: not what an Office file needs
    out.push({ name: new TextDecoder().decode(b.subarray(at + 46, at + 46 + nameLen)), size });
    at += 46 + nameLen + extra + comment;
  }
  return out;
}

function text(bytes: Uint8Array, name: string, ext: string) {
  if (SCRIPT_EXT.includes(ext)) return fail("Scripts can't be sent in a room: an agent could be talked into running one. Send the code as text in a message.", "script");
  if (PAGE_EXT.includes(ext)) return fail("Web pages, SVG and XML files can't be sent in a room: they can run scripts when opened.", "page");
  if (LINK_EXT.includes(ext)) return fail("Shortcuts can't be sent in a room: they point somewhere else, often to a program.", "shortcut");
  let s: string;
  try {
    s = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return fail(`This file isn't text, and only these can be sent: ${ALLOWED_FILES}.`, "not_text");
  }
  if (s.includes("\u0000")) return fail(`This file isn't text, and only these can be sent: ${ALLOWED_FILES}.`, "not_text");
  const head = s.trimStart().slice(0, 64).toLowerCase();
  if (head.startsWith("#!")) return fail("Scripts can't be sent in a room: an agent could be talked into running one. Send the code as text in a message.", "script");
  if (/^<(svg|html|!doctype html)/.test(head)) return fail("Web pages and SVG files can't be sent in a room: they can run scripts when opened.", "page");
  if (!TEXT_EXT.includes(ext)) return fail(`Only these can be sent: ${ALLOWED_FILES}. Rename a text file to .txt if that's what it is.`);
  const note = ext === "csv" || ext === "tsv" ? formulaNote(s, ext === "tsv" ? "\t" : ",") : undefined;
  return sized({ name: cleanName(name, ext), ext, mime: ext === "json" ? "application/json" : `text/${ext === "md" || ext === "markdown" ? "markdown" : ext === "csv" ? "csv" : ext === "tsv" ? "tab-separated-values" : "plain"}`, kind: "text", bytes, stripped: false, ...(note ? { note } : {}) });
}

/** How many cells Excel would read as a formula (=, +, @, or - not before a number). */
function formulaNote(s: string, sep: string): string | undefined {
  let n = 0;
  for (const line of s.split(/\r?\n/)) {
    for (const raw of line.split(sep)) {
      const cell = raw.trim().replace(/^["']+/, "");
      if (/^[=+@]/.test(cell) || /^-(?![\d.])/.test(cell)) n++;
    }
  }
  if (!n) return undefined;
  return `${n} cell${n === 1 ? "" : "s"} start${n === 1 ? "s" : ""} with =, +, - or @, which Excel can run as a formula. Open it as text, or check those cells before opening it in a spreadsheet.`;
}

/** Removes location and other hidden data from a photo. Anything it can't parse is stored as it came. */
function stripImage(b: Uint8Array, ext: string): { bytes: Uint8Array; stripped: boolean } {
  try {
    if (ext === "jpg") return stripJpeg(b);
    if (ext === "png") return stripPng(b);
    if (ext === "webp") return stripWebp(b);
  } catch {
    // a malformed image: keep it whole
  }
  return { bytes: b, stripped: false };
}

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** JPEG: drops APP1 (EXIF, XMP) and APP13 (IPTC) before the image data. */
function stripJpeg(b: Uint8Array) {
  const keep: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2, stripped = false;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return { bytes: b, stripped: false };
    const marker = b[i + 1];
    if (marker === 0xda) break; // start of scan: the rest is image data
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      keep.push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    const end = i + 2 + len;
    if (end > b.length) return { bytes: b, stripped: false };
    if (marker === 0xe1 || marker === 0xed) stripped = true;
    else keep.push(b.subarray(i, end));
    i = end;
  }
  keep.push(b.subarray(i));
  return stripped ? { bytes: join(keep), stripped } : { bytes: b, stripped };
}

/** PNG: drops eXIf and the text chunks (tEXt, iTXt, zTXt), which can hold location and XMP. */
function stripPng(b: Uint8Array) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const keep: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8, stripped = false;
  while (i + 12 <= b.length) {
    const len = view.getUint32(i);
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    const end = i + 12 + len;
    if (end > b.length) return { bytes: b, stripped: false };
    if (["eXIf", "tEXt", "iTXt", "zTXt"].includes(type)) stripped = true;
    else keep.push(b.subarray(i, end));
    i = end;
  }
  return stripped ? { bytes: join(keep), stripped } : { bytes: b, stripped };
}

/** WebP: drops the EXIF and XMP chunks and clears their flags. */
function stripWebp(b: Uint8Array) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const keep: Uint8Array[] = [];
  let i = 12, stripped = false;
  while (i + 8 <= b.length) {
    const type = String.fromCharCode(...b.subarray(i, i + 4));
    const len = view.getUint32(i + 4, true);
    const end = i + 8 + len + (len % 2);
    if (end > b.length + 1) return { bytes: b, stripped: false };
    if (type === "EXIF" || type === "XMP ") {
      stripped = true;
    } else {
      const c = b.slice(i, Math.min(end, b.length));
      if (type === "VP8X" && c.length > 8) c[8] &= ~(0x08 | 0x04);
      keep.push(c);
    }
    i = end;
  }
  if (!stripped) return { bytes: b, stripped };
  const body = join(keep);
  const out = join([b.subarray(0, 12), body]);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return { bytes: out, stripped };
}

/** A safe file name: no folders, no leading dots, no characters a file system refuses, and the
 *  extension of what the file really is. */
export function cleanName(name: string, ext: string): string {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
  // control characters are exactly what a file name must not carry
  // eslint-disable-next-line no-control-regex
  let stem = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^[.\s]+/, "").replace(/\.[A-Za-z0-9]{1,10}$/, "").trim();
  if (!stem) stem = "file";
  return `${stem.slice(0, FILE_LIMITS.nameMax - ext.length - 1)}.${ext}`;
}
