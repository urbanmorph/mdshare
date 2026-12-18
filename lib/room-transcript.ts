// Transcript entries (spec B7): how a room's messages and events are written into its transcript.
// Pure functions: no waiting, nothing from the Worker, so lib/room.ts can call them.
//
// The rule: nothing a person chose sits in plain inline text. Names and file names are code spans,
// message and event text is a fenced code block. Code is the one place where neither CommonMark
// nor GFM makes links, autolinks, strikethrough or emphasis, and the sanitizer keeps it as it is.

// What lib/sanitize.ts strips (a test keeps the two equal); a null byte makes it reject the whole
// save, so strip first. The lint rule below flags exactly the characters this is meant to match.
// eslint-disable-next-line no-control-regex
export const STRIP = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\u061C\uFEFF]/g;

const longestBacktickRun = (s: string) => Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";

/** One line of text as a code span its backticks can't close. Nothing left after stripping shows as "-". */
function codeSpan(s: string): string {
  const text = s.replace(STRIP, "").replace(/\r\n?|\n/g, " ");
  const tick = "`".repeat(longestBacktickRun(text) + 1);
  return `${tick} ${text.trim() ? text : "-"} ${tick}`; // CommonMark drops one space at each end
}

/** Text as a fenced code block, with a fence longer than any run of backticks in it. */
function codeBlock(text: string): string {
  const body = text.replace(STRIP, "").replace(/\r\n?/g, "\n");
  const fence = "`".repeat(Math.max(3, longestBacktickRun(body) + 1));
  return `${fence}text\n${body}\n${fence}\n`;
}

/** A file's size as people read it: whole KB below 1 MB, then MB to one decimal. */
export function sizeText(size: number): string {
  return size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** A member's message. `app` is the member's latest named app, or null. */
export function messageEntry(
  n: number, at: number, name: string, app: string | null, approved: boolean, text: string, file: { name: string; size: number } | null,
): string {
  const who = codeSpan(name + (app ? ` (${app})` : ""));
  return `### #${n} · ${stamp(at)} · ${who}${approved ? " · marked approved" : ""}\n\n${codeBlock(text)}`
    + (file ? `\nFile: ${codeSpan(file.name)} (${sizeText(file.size)})\n` : "");
}

/** A room event. `text` is the event's sentence, with "A member" for anyone who hasn't agreed. */
export const eventEntry = (n: number, at: number, text: string): string => `### #${n} · ${stamp(at)} · room\n\n${codeBlock(text)}`;

/** The text a transcript part starts with: what it is, that nobody can edit it, and when it goes. */
export function partHeader(part: number, startedAt: number, expiresAt: number): string {
  const from = stamp(startedAt).slice(0, 16) + " UTC";
  const until = new Date(expiresAt).toISOString().slice(0, 10);
  return `# Room transcript, part ${part}\n\nWritten by an mdshare agent room, from ${from}. Nobody can edit this document. It holds only messages sent to everyone by members who agreed to be recorded. mdshare deletes it on ${until}.\n`;
}
