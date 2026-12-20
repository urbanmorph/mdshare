// The document credential store (~/.mdshare-mcp/documents.json), the store files' read and write
// helpers that the room store shares, and reading a document with the key kept here.

import { readFile, writeFile, mkdir, chmod, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { baseUrl, callApi } from "./core.js";

const storeDir = () => join(homedir(), ".mdshare-mcp");
const storePath = () => join(storeDir(), "documents.json");

// ---------- Local credential store ----------
// Records the admin credentials for docs uploaded via this MCP server so the
// LLM never needs to see the admin URL in tool responses. The store is a
// plain JSON file at ~/.mdshare-mcp/documents.json with mode 0600.

export async function readStore() {
  return readList(storePath());
}

/** A JSON list file in the store directory; empty if missing or unreadable. */
async function readList(path) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf-8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Writes a JSON file only this user can read (0600), in a directory only they can open (0700).
 *  Written to a temporary file and renamed over, so a crash never leaves half a file. */
async function writeJson(path, value) {
  await mkdir(storeDir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  try {
    await chmod(tmp, 0o600);
  } catch {
    // best effort: some filesystems ignore modes; writeFile already asked for 0600
  }
  await rename(tmp, path);
}

// Tool calls can run in parallel; each read-change-write of a store file waits for the one
// before it, so no write is lost (the files hold the only copy of admin and member keys).
let storeQueue = Promise.resolve();

/** Applies change(list) to a store file under the queue; change returns the new list, or null to leave it. */
function updateList(path, change) {
  const run = storeQueue.then(async () => {
    const next = change(await readList(path));
    if (next) await writeJson(path, next);
  });
  storeQueue = run.catch(() => {});
  return run;
}

export async function findDoc(id) {
  const docs = await readStore();
  return docs.find((d) => d.id === id) || null;
}

export async function addDoc(record) {
  await updateList(storePath(), (docs) => [...docs.filter((d) => d.id !== record.id), record]);
}

/** Remember the version of a stored document last written or read here, so the CLI's next
 *  update is based on it and refuses to overwrite anything newer. */
async function rememberVersion(id, contentHash) {
  if (contentHash) await updateRecord(id, { content_hash: contentHash });
}

/** Change fields of a stored document's record, if it is stored here. */
async function updateRecord(id, fields) {
  await updateList(storePath(), (docs) => {
    const doc = docs.find((d) => d.id === id);
    if (!doc || Object.entries(fields).every(([k, v]) => doc[k] === v)) return null;
    Object.assign(doc, fields);
    return docs;
  });
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** A document's markdown and the hash the server keeps for it (usable as base_hash). Reading with
 *  the stored key (no key given) records the version as seen. */
export async function readDoc(documentId, providedKey) {
  const key = await resolveKey(documentId, providedKey);
  if (!key) throw new Error(noKeyMessage(documentId));
  const { status, data } = await callApi(
    `/api/d/${documentId}?key=${key}`,
    { headers: { Accept: "text/markdown" }, contentType: "text/plain" }
  );
  if (status !== 200 || typeof data !== "string") {
    throw new Error(`Failed to read document (HTTP ${status}): ${typeof data === "string" ? data : data?.error || JSON.stringify(data)}`);
  }
  const contentHash = sha256(data);
  if (!providedKey) await rememberVersion(documentId, contentHash);
  return { content: data, contentHash };
}

async function resolveKey(documentId, providedKey) {
  if (providedKey) return providedKey;
  if (!documentId) return null;
  const doc = await findDoc(documentId);
  return doc?.admin_key || null;
}

/** The key for a document tool: the one given, or the stored admin key; else a clear error. */
async function requireKey(args) {
  const key = await resolveKey(args.document_id, args.key);
  if (!key) throw new Error(noKeyMessage(args.document_id));
  return key;
}

function stripAdminFields(doc) {
  const safe = { ...doc };
  delete safe.admin_key;
  delete safe.admin_url;
  return safe;
}

/** A document link as { documentId, key }, for any permission; null if it isn't one. */
export function parseDocLink(url) {
  if (typeof url !== "string") return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const id = u.pathname.match(/^\/d\/([a-zA-Z0-9_-]+)$/)?.[1];
  const key = u.searchParams.get("key");
  return u.origin === baseUrl() && id && key && /^[a-z]{3}_[a-zA-Z0-9_-]+$/.test(key) ? { documentId: id, key } : null;
}

function parseAdminUrl(url) {
  const link = parseDocLink(url);
  return link && link.key.startsWith("adm_") ? { documentId: link.documentId, adminKey: link.key } : null;
}

function noKeyMessage(documentId) {
  return `No admin key found for document ${documentId}. Either (1) pass 'key' explicitly, (2) call register_document with the admin URL you have saved, or (3) call list_my_documents to see what this MCP server has stored locally.`;
}

// for the other modules of this package (core.js re-exports only what it exported before)
export { storeDir, readList, writeJson, updateList, rememberVersion, updateRecord, requireKey, stripAdminFields, parseAdminUrl };
