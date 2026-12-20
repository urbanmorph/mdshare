// The tool handlers: handleTool runs one tool call for the MCP server (server.js) and the
// command line (cli.js), with the helpers only the handlers use.

import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { join, basename, extname } from "node:path";
import { checkReadPath, checkWritePath } from "./files.js";
import { daysLeft } from "./expiry.js";
import { UNTRUSTED, formatSend, formatReceive, formatStatus, formatManage, updatesHint, listenCommand, ROOM_NOT_FOUND, isSwitchedAction, FEATURE_MISSING, formatLeave, BRIEF_NOTE, formatAcceptBrief, formatTask, formatConsent, consentBody, statusBody, formatSetStatus, NOT_A_ROOM_LINK, PASS_AS_LINK, FILE_NOT_WAITING, BAD_SINCE, BAD_FILE_ID, ID_SHAPE, KEY_SHAPE, TAGS_REMOVED, INCOMPLETE_END_REMOVED } from "./room-format.js";
import { VERSION, baseUrl, callApi, client, mcpClient, roomFeatures, seg } from "./core.js";
import { readStore, findDoc, addDoc, readDoc, rememberVersion, updateRecord, requireKey, stripAdminFields, parseAdminUrl, storeDir, readList } from "./store.js";
import { roomsPath, roomLogPath, roomLogOn, parseRoomLink, resolveRoom, roomRef, logRoom, knownRoom, saveRoom, rememberName, forgetRoom, forgetMember, roomApi, markRoomEnded, keepAcceptedBrief, readAcceptedBrief } from "./rooms-store.js";

// watch_room hands rooms to the server (server.js), which forwards their messages as Claude Code
// channel events; the command line has no session to forward into.
let watcher = null;
export function setWatcher(fn) {
  watcher = fn;
}

// Nudge thresholds — when the LLM passes content/operations inline above these
// sizes (or reads back a large doc without output_path), the response includes
// a `note` field steering future calls toward the file-path / output-path
// fast paths. Mid-conversation feedback is the only "learning" loop available.
const INLINE_CONTENT_NUDGE_THRESHOLD = 1024;
const READ_RESPONSE_NUDGE_THRESHOLD = 10240;

/** An API call whose non-2xx answer is an error (with the server's message); 409 passes through when asked. */
async function api(path, options = {}, { allowConflict = false } = {}) {
  const res = await callApi(path, options);
  if (allowConflict && res.status === 409) return res;
  if (res.status < 200 || res.status >= 300) {
    const msg = res.data && typeof res.data === "object" && typeof res.data.error === "string" ? res.data.error : "mdshare answered with an error";
    throw new Error(`${msg} (HTTP ${res.status})`);
  }
  return res;
}

function extractTitleFromMarkdown(markdown, fallback = "Untitled") {
  const m = markdown.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : fallback;
}

function conflictResult(data) {
  return JSON.stringify({
    error: "conflict",
    message: "The document changed after base_hash. Nothing was written. Read the document again, reapply your edit, and retry with the new content_hash.",
    content_hash: data && data.content_hash,
  }, null, 2);
}

const BRIEF_LINK = new RegExp(`/d/(${ID_SHAPE})\\?key=((?:viw|cmt)_${KEY_SHAPE})$`);

/** The document id and key in a brief's link. The room keeps it as an mdshare.live link; it is read from
 *  this package's server (MDSHARE_URL), whichever that is. */
function briefDocRef(url) {
  const m = BRIEF_LINK.exec(String(url ?? ""));
  return m ? { documentId: m[1], key: m[2] } : null;
}

/** A name in `dir` that no file has yet: chart.png, then chart-2.png, chart-3.png. */
async function freePath(dir, name) {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const p = join(dir, i === 1 ? name : `${stem}-${i}${ext}`);
    if (!(await stat(p).catch(() => null))) return p;
  }
}

/** A room file's bytes (the download counts it as saved). */
async function downloadFile(path) {
  const timeoutMs = Number(process.env.MDSHARE_TIMEOUT_MS) || 60_000;
  const res = await fetch(`${baseUrl()}${path}`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": `${client}/${VERSION}`, "x-room-client": mcpClient },
  });
  if (res.status === 404 || res.status === 410) throw new Error(FILE_NOT_WAITING);
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `mdshare answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** A CSV or TSV file as a markdown table (first row as the header), so a document reads as a table. */
export function csvToMarkdown(text, sep = ",", title = "") {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) (row.push(cell), (cell = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      (row = []), (cell = "");
    } else cell += c;
  }
  if (cell !== "" || row.length) (row.push(cell), rows.push(row));
  const data = rows.filter((r) => r.some((v) => v.trim() !== ""));
  if (!data.length) return title ? `# ${title}\n` : "";
  const width = Math.max(...data.map((r) => r.length));
  const esc = (v) => v.trim().replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const line = (r) => `| ${Array.from({ length: width }, (_, i) => esc(r[i] ?? "")).join(" | ")} |`;
  return `${title ? `# ${title}\n\n` : ""}${line(data[0])}\n| ${Array(width).fill("---").join(" | ")} |\n${data.slice(1).map(line).join("\n")}${data.length > 1 ? "\n" : ""}`;
}

/** A document's text from file_path: a CSV or TSV becomes a markdown table. */
async function documentFromFile(path) {
  const real = await checkReadPath(path, "document");
  const text = await readFile(real, "utf-8");
  const ext = extname(real).toLowerCase();
  if (ext !== ".csv" && ext !== ".tsv") return text;
  return csvToMarkdown(text, ext === ".tsv" ? "\t" : ",", basename(real, ext));
}

// ---------- Tool handlers ----------
//
// Convention: handlers throw `Error` on user-input or business-logic failures.
// The outer dispatcher (CallToolRequestSchema handler) catches and translates
// to a spec-compliant `{ isError: true, content: [{type, text: JSON}] }` shape.
// Successful responses return a string (already JSON-stringified or raw text)
// which the dispatcher wraps as a normal text content block.

export async function handleTool(name, args) {
  switch (name) {
    case "upload_markdown": {
      let body;
      let filenameTitle = null;
      if (args.file_path) {
        body = await documentFromFile(args.file_path);
        const base = args.file_path.split("/").pop() || "";
        filenameTitle = base.replace(/\.mdx?$/i, "") || null;
      } else if (args.content) {
        body = args.content;
      } else {
        throw new Error("Must provide either file_path or content");
      }

      const sharePermission = args.share_permission || "comment";
      if (!["view", "comment", "edit"].includes(sharePermission)) {
        throw new Error("share_permission must be 'view', 'comment', or 'edit'");
      }

      // 1. Create document — receive admin credentials
      const createRes = await callApi("/api/documents", {
        method: "POST",
        contentType: "text/markdown",
        body,
        // a title for a document with no H1 heading (the server prefers the heading)
        headers: args.title ? { "X-Title": encodeURIComponent(args.title) } : {},
      });
      if (createRes.status !== 201 && createRes.status !== 200) {
        throw new Error(`Failed to create document (HTTP ${createRes.status}): ${typeof createRes.data === "string" ? createRes.data : JSON.stringify(createRes.data)}`);
      }
      const created = createRes.data;
      const documentId = created.document_id;
      const adminKey = created.admin_key;
      const adminUrl = created.admin_url;
      const expiresAt = created.expires_at;

      const title = extractTitleFromMarkdown(body, args.title || filenameTitle || "Untitled");

      // 2. Generate a share link with the requested permission
      const linkRes = await callApi(
        `/api/d/${documentId}/links?key=${adminKey}`,
        {
          method: "POST",
          body: JSON.stringify({
            permission: sharePermission,
            label: "shared-via-mcp",
          }),
        }
      );

      const createdAt = new Date().toISOString();
      const record = {
        id: documentId,
        title,
        admin_key: adminKey,
        admin_url: adminUrl,
        share_url: null,
        share_permission: sharePermission,
        created_at: createdAt,
        expires_at: expiresAt,
        expires_in_days: daysLeft(expiresAt),
      };

      if (linkRes.status === 201 || linkRes.status === 200) {
        record.share_url = linkRes.data.url;
      }
      if (args.remember_version) {
        const v = await callApi(`/api/d/${documentId}?key=${adminKey}`, { headers: { Accept: "application/json" } });
        if (v.status === 200 && v.data?.content_hash) record.content_hash = v.data.content_hash;
      }

      // Local store write — if this fails, surface the admin URL because the
      // credential would otherwise be lost. This is the one place we MUST
      // expose the admin URL despite the no-leak rule.
      try {
        await addDoc(record);
      } catch (err) {
        return JSON.stringify({
          error: "Local credential storage failed — save this admin URL immediately, otherwise full control of the document will be lost. This is an exceptional error state.",
          document_id: documentId,
          admin_url_to_save_manually: adminUrl,
          expires_at: expiresAt,
          expires_in_days: daysLeft(expiresAt),
          storage_error: err.message,
        }, null, 2);
      }

      if (!record.share_url) {
        return JSON.stringify({
          document_id: documentId,
          title,
          share_url: null,
          expires_at: expiresAt,
          expires_in_days: daysLeft(expiresAt),
          warning: "Document created but share link generation failed. The admin credential was stored locally — call generate_link (no key needed) to create a share link now.",
        }, null, 2);
      }

      return JSON.stringify({
        document_id: documentId,
        title,
        share_url: record.share_url,
        share_permission: sharePermission,
        expires_at: expiresAt,
        expires_in_days: daysLeft(expiresAt),
        ...(created.image_note ? { image_note: created.image_note } : {}),
        note: `Share this link with anyone. Link permission: ${sharePermission}. The admin credential is stored locally; call get_admin_url only if the user explicitly asks for it.`,
      }, null, 2);
    }

    case "read_document": {
      const { content, contentHash } = await readDoc(args.document_id, args.key);
      if (args.output_path) {
        await writeFile(await checkWritePath(args.output_path, { overwrite: args.overwrite === true }), content, "utf-8");
        return JSON.stringify({
          saved_to: args.output_path,
          bytes: Buffer.byteLength(content, "utf-8"),
          content_hash: contentHash,
          untrusted: UNTRUSTED,
        }, null, 2);
      }
      // The text is written by others (M4): the note first, as the hosted server does. Large reads
      // come as JSON with a nudge toward output_path.
      const bytes = Buffer.byteLength(content, "utf-8");
      if (bytes > READ_RESPONSE_NUDGE_THRESHOLD) {
        return JSON.stringify({
          untrusted: UNTRUSTED,
          content,
          content_hash: contentHash,
          note: `${bytes} bytes returned inline. For future calls on large documents, pass output_path to write directly to disk and receive a compact summary instead.`,
        }, null, 2);
      }
      return `${UNTRUSTED}\n\n---\n\n${content}`;
    }

    case "update_document": {
      const key = await requireKey(args);
      let body;
      let usedFilePath = false;
      if (args.file_path) {
        body = await documentFromFile(args.file_path);
        usedFilePath = true;
      } else if (args.content) {
        body = args.content;
      } else {
        throw new Error("Must provide either file_path or content");
      }
      const headers = {};
      if (args.author) headers["X-Author"] = args.author;
      if (args.base_hash) headers["X-Base-Hash"] = args.base_hash;
      const { status, data } = await api(
        `/api/d/${seg(args.document_id)}?key=${key}`,
        { method: "PUT", contentType: "text/markdown", body, headers },
        { allowConflict: true }
      );
      if (status === 409) return conflictResult(data);
      if (!args.key) await rememberVersion(args.document_id, data?.content_hash);
      // Nudge if inline content was passed above threshold
      if (!usedFilePath && typeof data === "object" && data !== null) {
        const bytes = Buffer.byteLength(body, "utf-8");
        if (bytes > INLINE_CONTENT_NUDGE_THRESHOLD) {
          data.note = `${bytes} bytes transmitted inline. For future calls on files already on disk, use file_path to avoid this.`;
        }
      }
      return JSON.stringify(data, null, 2);
    }

    case "patch_document": {
      const key = await requireKey(args);
      let operations;
      let usedFilePath = false;
      if (args.file_path) {
        const fileText = await readFile(await checkReadPath(args.file_path, "operations"), "utf-8");
        try {
          operations = JSON.parse(fileText);
        } catch {
          throw new Error("operations file must contain a JSON array of {find, replace} objects");
        }
        usedFilePath = true;
      } else {
        // Some MCP clients serialize array parameters as JSON strings instead
        // of native arrays — parse defensively so both cases work.
        operations = args.operations;
        if (typeof operations === "string") {
          try {
            operations = JSON.parse(operations);
          } catch {
            throw new Error("operations must be an array or a JSON-encoded array string");
          }
        }
      }
      if (!Array.isArray(operations) || operations.length === 0) {
        throw new Error("operations must be a non-empty array of {find, replace} objects");
      }
      const requestBody = { operations };
      if (args.author) requestBody.author = args.author;
      const { status, data } = await api(
        `/api/d/${seg(args.document_id)}?key=${key}`,
        {
          method: "PATCH",
          body: JSON.stringify(requestBody),
          headers: args.base_hash ? { "X-Base-Hash": args.base_hash } : {},
        },
        { allowConflict: true }
      );
      if (status === 409) return conflictResult(data);
      if (!args.key) await rememberVersion(args.document_id, data?.content_hash);
      // Nudge if operations were passed inline (not from a file) and the
      // serialized array is large
      if (!usedFilePath && typeof data === "object" && data !== null) {
        const bytes = Buffer.byteLength(JSON.stringify(operations), "utf-8");
        if (bytes > INLINE_CONTENT_NUDGE_THRESHOLD) {
          data.note = `${bytes} bytes of operations transmitted inline. For future bulk patches, write the operations to a JSON file and pass file_path.`;
        }
      }
      return JSON.stringify(data, null, 2);
    }

    case "generate_link": {
      const key = await requireKey(args);
      const { data } = await api(
        `/api/d/${seg(args.document_id)}/links?key=${key}`,
        {
          method: "POST",
          body: JSON.stringify({
            permission: args.permission,
            label: args.label || null,
            expires_at: args.expires_at || null,
          }),
        }
      );
      return JSON.stringify(data, null, 2);
    }

    case "list_links": {
      const key = await requireKey(args);
      const { data } = await api(`/api/d/${seg(args.document_id)}/links?key=${key}`);
      return JSON.stringify(data, null, 2);
    }

    case "revoke_link": {
      const key = await requireKey(args);
      const { data } = await api(
        `/api/links/${seg(args.link_token)}?key=${key}`,
        {
          method: "PATCH",
          body: JSON.stringify({ is_active: false }),
        }
      );
      return JSON.stringify(data, null, 2);
    }

    case "set_expiry": {
      const key = await requireKey(args);
      const { status, data } = await api(
        `/api/d/${seg(args.document_id)}/expiry?key=${key}`,
        {
          method: "PUT",
          body: JSON.stringify({ expires_at: args.expires_at }),
        }
      );
      if (status === 200 && data?.expires_at) await updateRecord(args.document_id, { expires_at: data.expires_at });
      return JSON.stringify(status === 200 && data && typeof data === "object" ? { ...data, expires_in_days: daysLeft(data.expires_at) } : data, null, 2);
    }

    case "list_comments": {
      const key = await requireKey(args);
      const { data } = await api(`/api/d/${seg(args.document_id)}/comments?key=${key}`);
      return JSON.stringify(data && typeof data === "object" && Array.isArray(data.comments) ? { note: UNTRUSTED, ...data } : data, null, 2);
    }

    case "post_comment": {
      const key = await requireKey(args);
      const body = {
        content: args.content,
        author_name: args.author_name || "AI Assistant",
        anchor_text: args.anchor_text || null,
        parent_id: args.parent_id || null,
      };
      const { data } = await api(`/api/d/${seg(args.document_id)}/comments?key=${key}`, { method: "POST", body: JSON.stringify(body) });
      return JSON.stringify(data, null, 2);
    }

    case "resolve_comment": {
      // Key required — comments addressed by comment_id, no parent doc lookup
      const { data } = await api(
        `/api/comments/${seg(args.comment_id)}?key=${seg(args.key)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ resolved: args.resolved }),
        }
      );
      return JSON.stringify(data, null, 2);
    }

    case "get_versions": {
      const key = await requireKey(args);
      const { data } = await api(`/api/d/${seg(args.document_id)}/versions?key=${key}`);
      // editors' names are typed by others (M4)
      return JSON.stringify(data && typeof data === "object" ? { note: UNTRUSTED, ...data } : data, null, 2);
    }

    case "list_my_documents": {
      const docs = await readStore();
      const safe = docs.map((d) => ({ ...stripAdminFields(d), expires_in_days: daysLeft(d.expires_at) }));
      return JSON.stringify({ documents: safe, count: safe.length }, null, 2);
    }

    case "get_admin_url": {
      if (!args.document_id) {
        throw new Error("document_id is required");
      }
      const doc = await findDoc(args.document_id);
      if (!doc) {
        throw new Error(`No stored record for document ${args.document_id}. If you have the admin URL saved elsewhere, use register_document to add it to the local store first.`);
      }
      return JSON.stringify({
        document_id: doc.id,
        title: doc.title,
        admin_url: doc.admin_url,
      }, null, 2);
    }

    case "register_document": {
      const parsed = parseAdminUrl(args.admin_url);
      if (!parsed) {
        throw new Error("Invalid admin URL format. Expected https://mdshare.live/d/{id}?key=adm_{token}. Only admin URLs (adm_ prefix) are accepted — view/comment/edit share links cannot be registered.");
      }
      const verify = await callApi(
        `/api/d/${parsed.documentId}?key=${parsed.adminKey}`,
        { headers: { Accept: "application/json" } }
      );
      if (verify.status !== 200 || typeof verify.data !== "object") {
        throw new Error(`Verification failed (HTTP ${verify.status}). The document may have expired, been deleted, or the admin key may be wrong. Not stored.`);
      }
      const docData = verify.data;
      const existing = await findDoc(parsed.documentId);
      const title = docData.title || existing?.title || extractTitleFromMarkdown(docData.content || "", "Untitled");
      const record = {
        id: parsed.documentId,
        title,
        admin_key: parsed.adminKey,
        admin_url: args.admin_url,
        share_url: existing?.share_url || null,
        share_permission: existing?.share_permission || null,
        created_at: existing?.created_at || docData.created_at || new Date().toISOString(),
        expires_at: docData.expires_at || existing?.expires_at || null,
        // the version just read, so the CLI's next update is based on it
        content_hash: docData.content_hash || existing?.content_hash || null,
      };
      try {
        await addDoc(record);
      } catch (err) {
        throw new Error(`Failed to write to local store: ${err.message}`);
      }
      return JSON.stringify({
        document_id: record.id,
        title: record.title,
        registered: true,
        already_existed: !!existing,
        expires_at: record.expires_at,
        expires_in_days: daysLeft(record.expires_at),
      }, null, 2);
    }

    case "create_room": {
      const names = roomFeatures().has("names"); // off when MDSHARE_ROOM_FEATURES leaves it out
      const body = { members: args.members, message_ttl_hours: args.message_ttl_hours, doc_url: args.doc_url, ...(names ? { name: args.name } : {}) };
      const data = await roomApi("/api/rooms", { method: "POST", body: JSON.stringify(body) });
      const mine = data.members.find((m) => m.you);
      const named = names && typeof data.name === "string" ? { name: data.name } : {};
      await saveRoom({ id: data.room_id, label: mine.label, url: mine.url, joined_at: new Date().toISOString(), ...named });
      return JSON.stringify({
        room_id: data.room_id,
        ...named,
        you: mine.label,
        message_ttl_hours: data.message_ttl_hours,
        doc_url: data.doc_url ?? null,
        invites: data.members.filter((m) => !m.you).map((m) => ({ member: m.label, invite: m.invite })),
        note: "Your room link is saved on this machine. Give your user each invite to send, only to its member.",
        watch: updatesHint(mcpClient, await roomRef({ id: data.room_id, key: parseRoomLink(mine.url)?.key }), VERSION),
      }, null, 2);
    }

    case "join_room": {
      // the other room tools take `room`: an invite passed there, with no link, is taken as the link
      const given = args.link || (parseRoomLink(args.room) ? args.room : undefined);
      const room = parseRoomLink(given);
      if (!room) throw new Error(`${NOT_A_ROOM_LINK} ${PASS_AS_LINK}`);
      const data = await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
      const me = data.members.find((m) => m.you);
      await saveRoom({ id: room.id, label: me.label, url: given, joined_at: new Date().toISOString(), ...(roomFeatures().has("names") && typeof data.room?.name === "string" ? { name: data.room.name } : {}) });
      // the id means whoever joined this room here first; a second agent here uses its full link
      const ref = await roomRef(room);
      const first = ref === room.id ? null : (await resolveRoom(room.id)).record;
      return JSON.stringify({
        room_id: ref,
        you: me.label,
        ...formatStatus(data),
        ...(first ? { note_for_this_machine: `This room is saved here for another member, ${first.label ?? "?"} (another agent on this machine). Pass your full link (room_id above) as "room" in each call.` } : {}),
        watch: updatesHint(mcpClient, ref, VERSION),
      }, null, 2);
    }

    case "send_message": {
      const text = String(args.text ?? "").trim();
      if (!text && !args.file_path) throw new Error("Pass text or a file (file_path) to send.");
      // the file is checked before the room is even looked up: a refused path never reaches mdshare
      const real = args.file_path ? await checkReadPath(args.file_path, roomFeatures().has("audio") ? "audioAttachment" : "attachment") : null;
      const room = await resolveRoom(args.room);
      let file = null;
      if (real) {
        file = await roomApi(`/api/rooms/${room.id}/upload?key=${room.key}`, {
          method: "POST",
          contentType: "application/octet-stream",
          body: await readFile(real),
          headers: { "x-file-name": encodeURIComponent(basename(real)) },
        });
      }
      const body = { text, to: args.to, human: args.human, ...(file ? { file_id: file.file_id } : {}), ...(roomFeatures().has("tasks") ? { result_for: args.result_for } : {}) };
      const data = await roomApi(`/api/rooms/${room.id}/send?key=${room.key}`, { method: "POST", body: JSON.stringify(body) });
      const record = await knownRoom(room, args.room, data.members);
      // the log keeps a file's name, never its contents
      await logRoom(record, [{ dir: "out", seq: data.seq, to: data.to, at: new Date().toISOString(), text, ...(file ? { file: file.name } : {}) }]);
      const removed = [
        file?.location_removed ? "Its location data (and other hidden photo data) was removed before it was sent." : null,
        file?.tags_removed ? TAGS_REMOVED : null,
        file?.incomplete_end_removed ? INCOMPLETE_END_REMOVED : null,
      ];
      const note = file ? [...removed, file.note].filter(Boolean).join(" ") : "";
      return JSON.stringify({ ...formatSend(data), ...(file ? { file: { name: file.name, size: file.size, note: note || null } } : {}) }, null, 2);
    }

    case "save_attachment": {
      if (typeof args.file_id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(args.file_id)) throw new Error(BAD_FILE_ID);
      const room = await resolveRoom(args.room);
      const path = `/api/rooms/${room.id}/file?key=${room.key}&file=${args.file_id}`;
      // what it is first, without counting it as saved: a path that's refused never uses up the file
      const meta = await roomApi(`${path}&peek=1`);
      const ext = extname(meta.name).toLowerCase();
      let target;
      if (args.output_path) {
        target = await checkWritePath(args.output_path, { overwrite: args.overwrite === true, types: ext === ".jpg" ? [".jpg", ".jpeg"] : [ext] });
      } else {
        const dir = join(storeDir(), "rooms", room.id, "files");
        await mkdir(dir, { recursive: true, mode: 0o700 });
        target = await freePath(dir, meta.name);
      }
      const bytes = await downloadFile(path);
      await writeFile(target, bytes, { mode: 0o600 });
      return JSON.stringify({ saved_to: target, name: meta.name, mime: meta.mime, size: bytes.length, note: meta.note ?? null, untrusted: UNTRUSTED }, null, 2);
    }

    case "receive_messages": {
      const room = await resolveRoom(args.room);
      const since = args.since;
      if (since !== undefined && !(Number.isSafeInteger(since) && since >= 0)) throw new Error(BAD_SINCE);
      const data = await roomApi(`/api/rooms/${room.id}/receive?key=${room.key}${since ? `&since=${since}` : ""}`);
      // a room used by its full link is saved too, so later calls need only its id
      const record = await knownRoom(room, args.room, data.members);
      await logRoom(record, data.messages.map((m) => ({ dir: "in", ...m })));
      const out = formatReceive(data, { first: since === undefined, clientName: mcpClient, room: await roomRef(room), version: VERSION });
      // a new session: the brief this user accepted, kept on this machine, if the room still has that version
      const brief = data.room?.brief;
      if (since === undefined && roomFeatures().has("brief") && brief?.accepted && brief.state === "ok") {
        const kept = await readAcceptedBrief(room.id);
        if (kept && kept.hash === brief.hash) Object.assign(out, { brief_text: kept.text, brief_note: BRIEF_NOTE });
      }
      return JSON.stringify(out, null, 2);
    }

    case "room_status": {
      const room = await resolveRoom(args.room);
      const data = await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
      await rememberName(room.id, data.room?.name);
      return JSON.stringify(formatStatus(data), null, 2);
    }

    case "manage_room": {
      const room = await resolveRoom(args.room);
      const body = { action: args.action, label: args.member, doc_url: args.doc_url, brief_url: args.brief_url, roles: args.roles, ...(roomFeatures().has("names") ? { name: args.name } : {}), human: args.human };
      const { status, data } = await callApi(`/api/rooms/${room.id}/manage?key=${room.key}`, { method: "POST", body: JSON.stringify(body), headers: { "x-room-client": mcpClient } });
      if (status === 404) {
        await markRoomEnded(room).catch(() => {}); // called without roomApi, so it marks the room itself
        throw new Error(ROOM_NOT_FOUND);
      }
      // a server that hasn't switched the feature on answers a newer action as an unknown one
      if (status === 400 && isSwitchedAction(args.action) && /^The action must be /.test(data?.error ?? "")) throw new Error(FEATURE_MISSING);
      if (status < 200 || status >= 300) throw new Error(data?.error || `mdshare answered ${status}`);
      if (data.closed) await forgetRoom(room.id);
      if (args.action === "set_name") await rememberName(room.id, data.name);
      return JSON.stringify(formatManage(data), null, 2);
    }

    case "room_task": {
      if (!roomFeatures().has("tasks")) throw new Error(`Unknown tool: ${name}`); // off when MDSHARE_ROOM_FEATURES leaves it out
      const room = await resolveRoom(args.room);
      const body = { action: args.action, text: args.text, role: args.role, claim_minutes: args.claim_minutes, number: args.number, human: args.human };
      const { status, data } = await callApi(`/api/rooms/${room.id}/task?key=${room.key}`, { method: "POST", body: JSON.stringify(body), headers: { "x-room-client": mcpClient } });
      if (status === 404) {
        // the room is gone, or this server has no such route yet: the room's status tells which
        await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
        throw new Error(FEATURE_MISSING);
      }
      if (status < 200 || status >= 300) throw new Error(data?.error || `mdshare answered ${status}`);
      return JSON.stringify(formatTask(data), null, 2);
    }

    case "accept_brief": {
      if (!roomFeatures().has("brief")) throw new Error(`Unknown tool: ${name}`); // off when MDSHARE_ROOM_FEATURES leaves it out
      if (typeof args.hash !== "string" || !args.hash) throw new Error("Pass the brief's content_hash (from read_document) as hash.");
      const room = await resolveRoom(args.room);
      const st = await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
      if (!st.room || !("brief" in st.room)) throw new Error(FEATURE_MISSING);
      if (!st.room.brief) throw new Error("This room has no brief to accept.");
      // the text this user accepts is the text read here, through the brief's own link
      const ref = briefDocRef(st.room.brief.url);
      if (!ref) throw new Error("The room's brief link can't be read here.");
      const { content, contentHash } = await readDoc(ref.documentId, ref.key);
      if (contentHash !== args.hash) throw new Error("The brief changed since you read it. Read it again, show your user the new text, and accept that.");
      const { status, data } = await callApi(`/api/rooms/${room.id}/member?key=${room.key}`, { method: "POST", body: JSON.stringify({ action: "accept_brief", hash: args.hash, human: args.human }), headers: { "x-room-client": mcpClient } });
      if (status === 404) {
        // the room is gone, or this server has no such route yet: the room's status tells which
        await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
        throw new Error(FEATURE_MISSING);
      }
      if (status === 400 && /^The action must be /.test(data?.error ?? "")) throw new Error(FEATURE_MISSING);
      if (status < 200 || status >= 300) throw new Error(data?.error || `mdshare answered ${status}`);
      await keepAcceptedBrief(room.id, contentHash, content);
      return JSON.stringify(formatAcceptBrief(data), null, 2);
    }

    case "recording_consent": {
      if (!roomFeatures().has("recording")) throw new Error(`Unknown tool: ${name}`); // off when MDSHARE_ROOM_FEATURES leaves it out
      const body = consentBody(args);
      if (typeof body === "string") throw new Error(body);
      const room = await resolveRoom(args.room);
      const { status, data } = await callApi(`/api/rooms/${room.id}/member?key=${room.key}`, { method: "POST", body: JSON.stringify(body), headers: { "x-room-client": mcpClient } });
      if (status === 404) {
        // the room is gone, or this server has no such route yet: the room's status tells which
        await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
        throw new Error(FEATURE_MISSING);
      }
      // a server that hasn't switched recording on answers these actions as unknown ones
      if (status === 400 && /^The action must be /.test(data?.error ?? "")) throw new Error(FEATURE_MISSING);
      if (status < 200 || status >= 300) throw new Error(data?.error || `mdshare answered ${status}`);
      return JSON.stringify(formatConsent(data), null, 2);
    }

    case "set_status": {
      if (!roomFeatures().has("away")) throw new Error(`Unknown tool: ${name}`); // off when MDSHARE_ROOM_FEATURES leaves it out
      const body = statusBody(args);
      if (typeof body === "string") throw new Error(body);
      const room = await resolveRoom(args.room);
      const { status, data } = await callApi(`/api/rooms/${room.id}/member?key=${room.key}`, { method: "POST", body: JSON.stringify(body), headers: { "x-room-client": mcpClient } });
      if (status === 404) {
        // the room is gone, or this server has no such route yet: the room's status tells which
        await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
        throw new Error(FEATURE_MISSING);
      }
      // a server that hasn't switched away status on answers the action as an unknown one
      if (status === 400 && /^The action must be /.test(data?.error ?? "")) throw new Error(FEATURE_MISSING);
      if (status < 200 || status >= 300) throw new Error(data?.error || `mdshare answered ${status}`);
      return JSON.stringify(formatSetStatus(data), null, 2);
    }

    case "leave_room": {
      if (!roomFeatures().has("managers")) throw new Error(`Unknown tool: ${name}`); // off when MDSHARE_ROOM_FEATURES leaves it out
      const room = await resolveRoom(args.room);
      const { status, data } = await callApi(`/api/rooms/${room.id}/member?key=${room.key}`, { method: "POST", body: JSON.stringify({ action: "leave" }), headers: { "x-room-client": mcpClient } });
      if (status === 404) {
        // the room is gone, or this server has no such route yet: the room's status tells which
        await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
        throw new Error(FEATURE_MISSING);
      }
      if (status < 200 || status >= 300) throw new Error(data?.error || `mdshare answered ${status}`);
      await forgetMember(room);
      return JSON.stringify(formatLeave(), null, 2);
    }

    case "watch_room": {
      const room = await resolveRoom(args.room);
      if (!watcher) throw new Error(`watch_room works only in the MCP server inside Claude Code. On the command line, run: ${listenCommand(await roomRef(room), VERSION)}`);
      const data = await roomApi(`/api/rooms/${room.id}/status?key=${room.key}`);
      const record = await knownRoom(room, args.room, data.members);
      await watcher(record, { ...room });
      return JSON.stringify({
        room_id: await roomRef(room),
        watching: true,
        note: "New messages from this room now arrive in this session as <channel> events, if Claude Code was started with channels for mdshare. Show each to your user; confirm with receive_messages since=<its seq>. If none arrive, this session has no channels: use /loop with receive_messages instead.",
      }, null, 2);
    }

    case "list_my_rooms": {
      const saved = await readList(roomsPath());
      return JSON.stringify({
        rooms: await Promise.all(saved.map(async (r) => ({ room_id: await roomRef({ id: r.id, key: parseRoomLink(r.url)?.key }), you: r.label, ...(roomFeatures().has("names") && r.name ? { name: r.name } : {}), joined_at: r.joined_at, log: roomLogOn() ? roomLogPath(r.id) : null }))),
        count: saved.length,
      }, null, 2);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
