// What the MCP tools may read and write on this machine (security audit H1, Dec 2026). An agent can be
// talked into a call by text it reads (a room message, a document, a comment), so a call can only
// read text documents (and JSON operation files) and write text files. Never a dotfile or a file in
// a folder that holds keys, never through a symlink when writing, never over an existing file unless
// the call says overwrite: true. The command line (src/cli.js) follows the same rules for a file path:
// agents run it too. Its stdin ("-") and stdout are not limited. Errors never include a file's
// contents. Each error names its rule in `reason`, so the command line can word its advice for a person.
import { realpath, stat, lstat } from "node:fs/promises";
import { basename, dirname, extname, resolve, sep } from "node:path";

// a file sent in an agent room: what a room accepts (the server checks the bytes too, lib/room-files.ts)
const ATTACHMENT = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".docx", ".xlsx", ".pptx", ".csv", ".tsv", ".json", ".yaml", ".yml", ".txt", ".md", ".markdown"];
const TYPES = {
  document: [".md", ".markdown", ".mdx", ".txt", ".csv", ".tsv"],
  operations: [".json"],
  attachment: ATTACHMENT,
  // with the `audio` room feature on (handlers.js send_message), an MP3 too
  audioAttachment: [...ATTACHMENT, ".mp3"],
};
const WRITE_TYPES = [".md", ".markdown", ".mdx", ".txt"];
// Folders that hold keys and credentials, wherever they are. Other dot folders (~/.claude/plans,
// a project's .github) stay usable: agents upload plans and docs from them.
const SECRET_DIRS = [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".1password"];
const SECRET_PAIRS = [[".config", "gcloud"], [".config", "gh"]];

function secretFolder(path) {
  const parts = path.split(sep);
  if (parts.some((p) => SECRET_DIRS.includes(p))) return true;
  return parts.some((p, i) => SECRET_PAIRS.some(([a, b]) => p === a && parts[i + 1] === b));
}

/** Why the path can't be used, or null: its folder ("keys"), its name ("dotfile") or its type ("type"). */
function refusal(path, types) {
  if (secretFolder(path)) return { reason: "keys", why: "it's in a folder that holds keys or credentials" };
  const name = basename(path);
  if (name.startsWith(".")) return { reason: "dotfile", why: "dotfiles (names starting with a dot) are refused" };
  if (!types.includes(extname(name).toLowerCase())) return { reason: "type", why: `only ${types.join(", ")} files are allowed here` };
  return null;
}

/**
 * An error whose message is `sentence`, then `advice` for an agent if any. `reason` names the rule and
 * `sentence` is kept alone, so the command line can give its own advice without reading the words.
 */
function refused(reason, sentence, advice) {
  return Object.assign(new Error(advice ? `${sentence} ${advice}` : sentence), { reason, sentence });
}

/**
 * The real path of a file the tool may read, or an error. `kind`: "document" (markdown and text),
 * "operations" (a JSON file of patch operations), "attachment" (a file for a room) or "audioAttachment"
 * (the same, with MP3). Symlinks are followed first, so a harmless-looking
 * name can't lead to a key.
 */
export async function checkReadPath(path, kind) {
  const given = resolve(String(path));
  let real;
  try {
    real = await realpath(given);
  } catch {
    throw refused("missing", `No file at ${given}.`, "Pass the full path of an existing file.");
  }
  const no = refusal(given, TYPES[kind]) ?? refusal(real, TYPES[kind]);
  if (no) throw refused(no.reason, `Refused to read ${given}: ${no.why}.`, "Upload the text another way if it's really meant to be shared.");
  if (!(await stat(real)).isFile()) throw refused("not-file", `${given} is not a file.`);
  return real;
}

/**
 * The path a tool may write to, or an error: a text file in an existing folder, not a dotfile, not in
 * a folder that holds keys, not a symlink, and not an existing file unless `overwrite` is true.
 */
export async function checkWritePath(path, { overwrite = false, types = WRITE_TYPES } = {}) {
  const given = resolve(String(path));
  let folder;
  try {
    folder = await realpath(dirname(given));
  } catch {
    throw refused("missing", `Refused to write ${given}: its folder doesn't exist.`);
  }
  const target = resolve(folder, basename(given));
  const no = refusal(given, types) ?? refusal(target, types);
  if (no) throw refused(no.reason, `Refused to write ${given}: ${no.why}.`);
  const existing = await lstat(target).catch(() => null);
  if (existing?.isSymbolicLink()) throw refused("symlink", `Refused to write ${given}: it's a symbolic link.`);
  if (existing && !existing.isFile()) throw refused("not-file", `Refused to write ${given}: it's not a file.`);
  if (existing && !overwrite) {
    throw refused("exists", `${given} already exists.`, "To replace it, call again with overwrite: true (only if your user wants that file replaced).");
  }
  return target;
}
