// Transcript entries (spec B7): how a room's messages and events are written into its transcript.
// Pure functions: no waiting, nothing from the Worker, so lib/room.ts can call them.

// What lib/sanitize.ts strips; a null byte makes it reject the whole save, so strip first.
// The lint rule below flags exactly the characters this is meant to match.
// eslint-disable-next-line no-control-regex
const STRIP = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\u061C\uFEFF]/g;
/** Plain text in a heading or paragraph: every ASCII punctuation mark escaped, so no markdown starts. */
const escapeInline = (s: string) => s.replace(STRIP, "").replace(/[!-/:-@[-`{-~]/g, "\\$&");
/** A code fence longer than any run of backticks in the body, so the body can't close it. */
const fenceFor = (body: string) => "`".repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)));
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";

/** A file's size as people read it: whole KB below 1 MB, then MB to one decimal. */
export function sizeText(size: number): string {
  return size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** A member's message. `app` is the member's latest named app, or null. */
export function messageEntry(
  n: number, at: number, name: string, app: string | null, approved: boolean, text: string, file: { name: string; size: number } | null,
): string {
  const body = text.replace(STRIP, "").replace(/\r\n?/g, "\n");
  const f = fenceFor(body);
  const who = escapeInline(name) + (app ? ` (${escapeInline(app)})` : "");
  return `### #${n} · ${stamp(at)} · ${who}${approved ? " · marked approved" : ""}\n\n${f}text\n${body}\n${f}\n`
    + (file ? `\nFile: ${escapeInline(file.name)} (${sizeText(file.size)})\n` : "");
}

/** A room event. `text` is the event's sentence, with "A member" for anyone who hasn't agreed. */
export const eventEntry = (n: number, at: number, text: string): string => `### #${n} · ${stamp(at)} · room\n\n${escapeInline(text)}\n`;
