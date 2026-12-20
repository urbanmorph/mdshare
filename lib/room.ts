// An agent room: a chat for a few members' agents (supporting-docs/agent-rooms-prd).
// A message waits only until every recipient has confirmed it, or until the room's message lifetime
// passes; then it's deleted. Nothing about a message is kept afterwards.
//
// This is the room's logic over the Durable Object's SQLite (worker/agent-room.ts). It is
// synchronous on purpose: a Durable Object runs one request at a time, and SQL with no `await`
// in between commits as one unit, so each call is atomic without explicit transactions.
// Callers pass key *hashes* (lib/tokens.ts hashToken), so raw keys never reach storage.
import { nanoid } from "nanoid";
import { NO_FEATURES, type RoomFeatures } from "./room-features.ts";
import { generateToken } from "./tokens.ts";

import { sizeText, messageEntry, eventEntry, partHeader } from "./room-transcript.ts";

export const ROOM = {
  minMembers: 2,
  maxMembers: 8,
  labelMax: 40,
  textMaxBytes: 8 * 1024,
  maxPending: 100,
  receiveBatch: 50,
  ttlDefaultMs: 24 * 3_600_000,
  ttlMinMs: 3_600_000,
  ttlMaxMs: 7 * 24 * 3_600_000,
  /** checked in this recently means listening now */
  liveMs: 2 * 60_000,
  /** a quiet room is deleted this long after its last message lifetime ran out */
  graceMs: 7 * 24 * 3_600_000,
  /** agent messages in a row, with no message a person typed or approved, before sends are refused
   *  (with the `limits` switch on, each member's own limits below apply instead) */
  hopLimit: 20,
  /** `limits`: messages one member may send with no person approving one, in an hour and in a day */
  unapprovedPerHour: 10,
  unapprovedPerDay: 30,
  /** `limits`: a link's named app holds it this long after its last call; another named app is refused */
  oneAppMs: 10 * 60_000,
  /** usage counts wait in the room at most this long before going to the stats table */
  statsFlushMs: 10 * 60_000,
  /** a member's link used from a second app within this long counts as two agents on one link */
  sharedLinkWindowMs: 10 * 60_000,
  /** and that member is told so for this long */
  sharedLinkNoticeMs: 60 * 60_000,
  /** files (lib/room-files.ts) a room holds at once, and their total size */
  maxFiles: 20,
  filesMaxBytes: 50 * 1024 * 1024,
  /** an upload never attached to a message is deleted after this long */
  orphanFileMs: 60 * 60_000,
  /** a file everyone it was sent to has saved can be fetched again for this long, then it's deleted
   *  (or sooner, when its message lifetime ends): a download that broke, or a save that failed, isn't lost */
  fileGraceMs: 60 * 60_000,
  /** room events (messages the room itself writes) waiting at once: one more drops the oldest */
  maxEvents: 50,
  /** recording (the spec's B6) */
  rec: {
    /** waiting entries are saved once the oldest is this old, or at once when batchRows wait */
    saveMs: 10 * 60_000,
    batchRows: 50,
    /** a part closes at this size or this age; a room gets maxParts of them, ever */
    partBytes: 256 * 1024,
    partMs: 30 * 24 * 3_600_000,
    maxParts: 10,
    /** a part's document is deleted this long after it starts (mdshare's own rule for documents) */
    docMs: 90 * 24 * 3_600_000,
    /** entries waiting at once; more than this stops the recording */
    outboxMax: 200,
    /** failed tries in a row before the recording stops, and the wait before try n (n times this) */
    maxFails: 5,
    retryMs: 2 * 60_000,
    /** a start or a delete that has waited this long counts as failed; a stop that began this long ago is finished by the room itself */
    staleMs: 60_000,
    /** a member who stopped being recorded can agree again only after this long: otherwise the two lines
     *  each change writes could be used to fill the transcript */
    agreeAgainMs: 10 * 60_000,
  },
  /** the room's brief (the `brief` switch; spec §1, B5) */
  brief: {
    /** its state is read after a call at most this often; no alarm ever wakes a room for it */
    checkMs: 15 * 60_000,
    /** a changed brief is announced at most this often (the stored hash changes every time) */
    tellMs: 60 * 60_000,
    /** every reply warns this long before the brief (or its link) expires */
    warnMs: 7 * 24 * 3_600_000,
    /** a read that failed (or ran out of time) is tried again this long after, not at the very next call:
     *  with the database down, every call would otherwise wait for it */
    retryMs: 60_000,
  },
  /** open tasks and roles (the `tasks` switch; spec §3) */
  tasks: {
    /** tasks a room holds at once, and roles it has */
    max: 50,
    roles: 8,
    /** how long a claim lasts unless the poster chose otherwise, and the range they may choose (minutes) */
    claimDefaultMin: 60,
    claimMinMin: 15,
    claimMaxMin: 1440,
    /** a task goes this long after it was posted, if nobody holds it then; never moved */
    lifeMs: 7 * 24 * 3_600_000,
    /** status lists at most this much of each task's text */
    listChars: 2000,
  },
  /** away status (the `away` switch; spec §7): its time must be more than minMs and at most maxMs ahead */
  status: {
    minMs: 60_000,
    maxMs: 7 * 24 * 3_600_000,
  },
  /** the room's name (the `names` switch; spec §8): one line, at most this many characters */
  name: { maxChars: 60 },
} as const;

/** The words a member's status may be (spec §7): no free text, so nothing another member wrote is in every reply. */
export const STATUS_WORDS = ["away", "busy", "off"] as const;
export type StatusWord = (typeof STATUS_WORDS)[number];
const isStatusWord = (w: unknown): w is StatusWord => (STATUS_WORDS as readonly unknown[]).includes(w);

/** Names the room itself speaks under, so no new member may take them (with the `managers` switch). */
const RESERVED_NAMES = new Set(["room", "mdshare"]);
const NEEDS_PERSON = "Ask your user first. Once they approve, call again with human: true.";

/** The usage counts a room keeps (no content), sent to the D1 stats table now and then. */
export const ROOM_STATS = [
  "room_messages_sent",
  "room_messages_confirmed",
  "room_messages_expired",
  "room_files_sent",
  "room_files_saved",
  "rooms_active",
  "room_hop_limit",
  "room_throttled",
  "room_calls_claude",
  "room_calls_claude_code",
  "room_calls_chatgpt",
  "room_calls_codex",
  "room_calls_cursor",
  "room_calls_vscode",
  "room_calls_antigravity",
  "room_calls_gemini",
  "room_calls_windsurf",
  "room_calls_devin",
  "room_calls_cli",
  "room_calls_direct",
  "room_calls_copilot",
  "room_calls_cline",
  "room_calls_zed",
  "room_calls_goose",
  "room_calls_opencode",
  "room_calls_crush",
  "room_calls_amp",
  "room_calls_amazon_q",
  "room_calls_other",
] as const;
export type RoomStat = (typeof ROOM_STATS)[number];

/** One room's anonymous summary (Room.summary). */
export type RoomSummary = {
  id: string;
  created_day: string;
  ended: "closed" | "expired" | null;
  ended_day: string | null;
  lifetime_hours: number;
  active_minutes: number;
  members_added: number;
  members_used: number;
  senders: number;
  messages_sent: number;
  messages_read: number;
  messages_expired: number;
  turns: number;
  reply_avg_seconds: number | null;
  max_message_bytes: number;
  apps: Record<string, number>;
  calls: Record<string, number>;
  limits: { members_cap: number; waiting_cap: number; too_large: number; inactive_recipients: number; hop_limit: number; second_app?: number; throttled: Record<string, number> };
  errors: Record<string, number>;
  /** files by kind (image, pdf, office, text), how many were saved, refusals by reason: no names */
  files: { sent: Record<string, number>; saved: number; refused: Record<string, number> };
  /** recording, only for a room that ever recorded: starts, members who agreed, saves, parts, stops by reason, entries lost. Counts only. */
  recording?: Record<string, number>;
  /** the brief, only for a room that ever had one: set, accepted (each member once per version), changed (announced), unreadable. Counts only. */
  brief?: Record<string, number>;
  /** tasks, only for a room that ever used them: roles_set, posted, claimed, results, released, ran_out, expired, cancelled. Counts only: no text, names or role names. */
  tasks?: Record<string, number>;
  /** away status, only for a room that ever used it: set, cleared. Counts only: no names or words. */
  status?: Record<string, number>;
  /** the room's name, only for a room that ever had one: set, cleared. Counts only: never the name. */
  name?: Record<string, number>;
};
/** A file waiting in a room (no content: that is in R2, under the room's id and this id). */
export type RoomFile = { id: string; name: string; mime: string; size: number; note: string | null };
/** The kind of a file by its type, for the summary's counts. */
export const fileKind = (mime: string) =>
  mime.startsWith("image/") ? "image" : mime === "application/pdf" ? "pdf" : mime.includes("officedocument") ? "office" : "text";
/** What a message says about its file, so an app that doesn't know files still sees one was sent. */
export function fileLine(f: { name: string; size: number }): string {
  return `File: ${f.name} (${sizeText(f.size)}). Get it with save_attachment (mdshare-mcp 1.8.8 or later) or open_attachment (mdshare.live/mcp).`;
}
/** The app groups room calls are counted under (clientOf), one room_calls_<name> stat each. */
export const CLIENTS = [
  "claude", "claude_code", "chatgpt", "codex", "cursor", "vscode", "antigravity", "gemini",
  "windsurf", "copilot", "cline", "zed", "goose", "opencode", "crush", "amp", "amazon_q", "devin",
  // not AI apps: mdshare's own command line, someone's own program calling the room's address, and anything else
  "cli", "direct", "other",
] as const;
export type Client = (typeof CLIENTS)[number];
const APP_NAMES: Record<Client, string> = {
  claude: "Claude",
  claude_code: "Claude Code",
  chatgpt: "ChatGPT",
  codex: "Codex",
  cursor: "Cursor",
  vscode: "VS Code",
  antigravity: "Antigravity",
  gemini: "Gemini",
  windsurf: "Windsurf",
  devin: "Devin",
  cli: "the mdshare command line",
  direct: "a program of their own",
  copilot: "GitHub Copilot",
  cline: "Cline",
  zed: "Zed",
  goose: "Goose",
  opencode: "opencode",
  crush: "Crush",
  amp: "Amp",
  amazon_q: "Amazon Q",
  other: "another app",
};
/** `limits`: one app for "one app per link": the claude.ai connector inside Claude Code reports itself as Claude. */
const CLAUDE_APPS: ReadonlySet<string> = new Set(["claude", "claude_code"]);

/** Which app a request came from, by its user agent or the name it reports (clientInfo), in a few fixed
 *  groups, so no free text is stored. Names: github.com/apify/mcp-client-capabilities, and our own tests.
 *  Each group's own name maps back to it: the hosted server passes the group on to the room API. */
/** Callers that name no AI app: the one-app rule never refuses them, and they never mark a link as in use. */
const UNNAMED: ReadonlySet<Client> = new Set<Client>(["other", "cli", "direct"]);

/**
 * How a call to a room came, for the usage counts: through an AI app (its group, clientOf), through
 * mdshare's command line, or directly from someone's own program. `named` is the x-room-client header,
 * which only mdshare's own software sends: the package passes on the name the AI app announced, its
 * command line names itself, and the hosted server passes the group it worked out. A call with neither
 * that header nor the package's user agent is someone's own program, whatever its user agent says: a name
 * a user chose is never taken for an app.
 */
export function callerOf(named: string | null, userAgent: string | null): Client {
  if (named === null && !/^mdshare-/i.test(userAgent ?? "")) return "direct";
  return clientOf(`${named ?? ""} ${userAgent ?? ""}`);
}

export function clientOf(userAgent: string | null): Client {
  const ua = (userAgent ?? "").toLowerCase();
  if (ua.includes("mdshare-cli")) return "cli"; // mdshare's own command line, with no AI app
  // the two groups that aren't apps, when the group's own name comes first (the hosted server passes a
  // group on by name, ahead of its user agent); never as a word inside a longer name, such as "Devin-CLI"
  const first = /^\s*(cli|direct)(\s|$)/.exec(ua)?.[1];
  if (first) return first as Client;
  const word = (w: string) => new RegExp(`(^|[^a-z0-9])${w}($|[^a-z0-9])`).test(ua); // for short names
  // first: Devin's user agent is "Devin-CLI/<version> (<ide>)", and the ide can name another app
  if (ua.includes("devin")) return "devin";
  if (ua.includes("codex")) return "codex";
  if (ua.includes("chatgpt") || ua.includes("openai")) return "chatgpt";
  if (ua.includes("cursor")) return "cursor"; // before vscode: Cursor's own name can say "cursor-vscode"
  if (ua.includes("windsurf")) return "windsurf"; // before vscode: it's built on VS Code too
  if (word("cline") || ua.includes("roo-code") || ua.includes("kilo-code")) return "cline"; // Cline and its forks
  if (ua.includes("visual studio code") || ua.includes("vscode")) return "vscode"; // Copilot in VS Code too
  if (ua.includes("copilot")) return "copilot"; // in JetBrains, Xcode and the command line
  if (ua.includes("antigravity")) return "antigravity"; // before gemini: Antigravity runs Gemini models
  if (ua.includes("gemini")) return "gemini";
  if (ua.includes("claude-code") || ua.includes("claude code") || ua.includes("claude_code")) return "claude_code"; // the CLI, apart from claude.ai and Desktop
  if (ua.includes("claude") || ua.includes("anthropic")) return "claude";
  if (ua.includes("opencode")) return "opencode";
  if (ua.includes("q-dev-cli") || ua.includes("amazon_q") || ua.includes("amazon q")) return "amazon_q";
  if (word("zed")) return "zed";
  if (word("goose")) return "goose";
  if (word("crush")) return "crush";
  if (word("amp")) return "amp";
  return "other";
}

/** The slice of the Durable Object SQL API (ctx.storage.sql) the room uses. */
export type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): unknown[] } };
/** `status`: the member's stored status ("away@<ms>"), read with the `away` switch on. */
type MemberRow = { idx: number; label: string; last_seen: number | null; status?: string | null };

export class RoomError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Member = { idx: number; label: string };
/** `creator` marks the owner (the name is kept for older clients, which read it to know who can manage);
 *  `owner` and `manager` come with the `managers` switch. */
export type MemberState = { label: string; state: "live" | "async" | "away"; last_seen: string | null; you?: true; creator?: true; owner?: true; manager?: true; status?: MemberStatus };
/** A member's own word for why they may be slow to answer, until when (the `away` switch). */
export type MemberStatus = { word: StatusWord; until: string };
/** What a reply says about the room itself. Each part comes with its feature's switch; none on, no block. */
/** The brief's state as the database holds it now (lib/room-doc.ts briefState): no content. */
export type BriefRead = { state: "ok" | "too_large" | "gone"; why?: string; hash: string | null; bytes: number; expires_at: string | null };
/** A link that may be the room's brief (lib/room-doc.ts briefLink), with its state read just now. */
export type BriefFound = { url: string; doc_id: string; link_id: string } & BriefRead;
/** Which brief a read was for. */
export type BriefChecking = { doc_id: string; link_id: string };
/** The brief as the room keeps it (kv `brief`). `why` says why it can't be followed, when it can't. */
type Brief = {
  url: string; doc_id: string; link_id: string; hash: string; bytes: number; expires_at: string | null;
  state: BriefRead["state"]; why: string | null; checked_at: number; told_at: number | null;
};

export type RoomBlock = {
  /** the room's name, when it has one (the `names` switch) */
  name?: string;
  owner?: string;
  managers?: string[];
  brief?: { url: string; hash: string; state: BriefRead["state"]; accepted: boolean; expires: string | null } | null;
  recording?: { on: true; you_agreed: boolean; transcript: string[] } | { on: false; stopped: string | null; transcript: string[] };
  roles?: Record<string, string[]>;
  /** receive and wait: how many open tasks this member could take, and the one they hold; status: every task */
  tasks?: { open: number; for_you: number; yours: number | null } | TaskItem[];
};
/** A task as status lists it. `until`: when the claim runs out, if it is claimed. */
export type TaskItem = { number: number; from: string; role: string | null; claimed_by: string | null; text: string; text_cut?: true; until?: string };
/** A row of the tasks table. */
type TaskRow = {
  number: number; poster: number; poster_label: string; body: string; role: string | null;
  claimer: number | null; claimed_at: number | null; claim_ms: number; expires_at: number; at: number;
};

/** A transcript part's document as the saver reads it. */
export type PartDoc = { content: string; content_hash: string; expires_at: string | null; hidden_at: string | null };
/** A document's hash and size as the database now holds it (after the sanitizer). */
export type Stored = { content_hash: string; bytes: number };
/** Everything needed to create a part's document and its view link, chosen before the database call so a retry makes the same one. */
export type PartPlan = { part: number; doc_id: string; link_id: string; token: string; header: string; expires_at: string; started_at: number };
/** What the saver does next (Room.saveDecide). */
export type SaveStep = { do: "nothing" } | { do: "settle" | "read"; gen: number; doc_id: string } | { do: "part"; gen: number; plan: PartPlan };
/** Why a recording stopped. */
export type StopWhy = "by" | "parts_full" | "deleted" | "expired" | "under_review" | "changed" | "save_failed" | "off";
type PartRow = { part: number; doc_id: string; url: string; started_at: number; expires_at: number; hash: string; bytes: number };
/** The recording's state (kv `rec`). `gen` goes up at every start; consent and every waiting step are tied to it. */
type Rec = {
  gen: number; on: boolean; starting_at: number | null; deleting_at: number | null; next_entry: number; parts_made: number;
  part: number | null; plan: PartPlan | null; roll: boolean;
  /** A save whose outcome isn't known yet: the highest entry in it, the part it went to, and the members
   *  who withdrew or left since it began (`gone`): if it never landed, theirs are not written after all. */
  saving: { upto: number; part: number; gone?: number[] } | null;
  fails: number; retry_at: number | null; stopped: { why: StopWhy; at: number; lost: number } | null;
  /** A stop by the owner or a manager that has begun (its line is written) but not finished: who, and when. */
  stopping?: { by: number; at: number } | null;
};
const NO_REC: Rec = { gen: 0, on: false, starting_at: null, deleting_at: null, next_entry: 1, parts_made: 0, part: null, plan: null, roll: false, saving: null, fails: 0, retry_at: null, stopped: null, stopping: null };

const STOP_WHY: Record<Exclude<StopWhy, "by">, string> = {
  parts_full: `this room has used its ${ROOM.rec.maxParts} transcript parts`,
  deleted: "the transcript was deleted",
  expired: "the transcript expired",
  under_review: "readers reported the transcript, and mdshare is reviewing it",
  changed: "the transcript was changed from outside the room",
  save_failed: "mdshare couldn't save to the transcript",
  off: "recording is switched off",
};
/** What everyone is told when a recording stops. */
function stopText(why: StopWhy, lost: number, by?: string): string {
  const what = why === "by" ? (by ? `${by} stopped the recording.` : "The recording was stopped.") : `Recording stopped: ${STOP_WHY[why]}.`;
  return lost ? `${what} ${lost} message${lost === 1 ? " was" : "s were"} not saved.` : what;
}

const KV = "CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v) WITHOUT ROWID";
/** Version 2 added kv and messages.sender_label (so a removed member's messages keep their name).
 *  Version 3 added files: messages.file, files and file_waiting.
 *  Version 4 added messages.event (a message the room itself wrote), the owner record, and the tables
 *  for tasks and recording (the spec's B2). They change nothing until a feature is switched on.
 *  Version 5 added the saved times: file_waiting.saved_at (this member saved it; the row stays, so they
 *  can fetch it again) and files.saved_at (everyone it was sent to has; it goes ROOM.fileGraceMs later). */
const SCHEMA_VERSION = 5;
const V4_TABLES = `
CREATE TABLE IF NOT EXISTS tasks (number INTEGER PRIMARY KEY, poster INTEGER NOT NULL, poster_label TEXT NOT NULL, body TEXT NOT NULL, role TEXT, claimer INTEGER, claimed_at INTEGER, claim_ms INTEGER NOT NULL, expires_at INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (n INTEGER PRIMARY KEY, member INTEGER, body TEXT NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS parts (part INTEGER PRIMARY KEY, doc_id TEXT NOT NULL, link_id TEXT NOT NULL, url TEXT NOT NULL, started_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, hash TEXT NOT NULL, bytes INTEGER NOT NULL);
`;
const FILE_TABLES = `
CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, sender INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, note TEXT, seq INTEGER, at INTEGER NOT NULL, saved_at INTEGER);
CREATE TABLE IF NOT EXISTS file_waiting (member INTEGER NOT NULL, file TEXT NOT NULL, saved_at INTEGER, PRIMARY KEY (member, file)) WITHOUT ROWID;
`;
const SCHEMA = `
${KV};
CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), room_id TEXT NOT NULL, ttl_ms INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (idx INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE COLLATE NOCASE, key_hash TEXT NOT NULL UNIQUE, last_seen INTEGER);
CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, sender INTEGER NOT NULL, sender_label TEXT, body TEXT NOT NULL, at INTEGER NOT NULL, file TEXT, event TEXT);
CREATE INDEX IF NOT EXISTS messages_at ON messages (at);
CREATE TABLE IF NOT EXISTS pending (member INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (member, seq)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS pending_seq ON pending (seq);
CREATE TABLE IF NOT EXISTS notices (sender INTEGER NOT NULL, seq INTEGER NOT NULL, unread_by TEXT NOT NULL, PRIMARY KEY (sender, seq)) WITHOUT ROWID;
${FILE_TABLES}${V4_TABLES}`;

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "17 Mar": a date as people read it, in UTC. */
const dayMonth = (at: string) => {
  const d = new Date(at);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};
const bytes = (s: string) => new TextEncoder().encode(s).length;

/** A message as stored, with its file's columns (null without a file, or once the file is gone). */
type MessageRow = { seq: number; from: string; text: string; at: number; event: string | null; file_id: string | null; file_name: string | null; file_mime: string | null; file_size: number | null; file_note: string | null };
const FILE_COLS = "f.id AS file_id, f.name AS file_name, f.mime AS file_mime, f.size AS file_size, f.note AS file_note";
/** A message as members get it: its file, if it still waits, under `file`. A message the room itself
 *  wrote (a room event) is from "room" and names its kind under `event`. */
export type RoomMessage = { seq: number; from: string; text: string; at: string; file?: RoomFile; event?: string };
function withFile(m: MessageRow): RoomMessage {
  const { file_id, file_name, file_mime, file_size, file_note, event, ...rest } = m;
  const out = { ...rest, at: iso(m.at)!, ...(event ? { event } : {}) };
  return file_id ? { ...out, file: { id: file_id, name: file_name!, mime: file_mime!, size: file_size!, note: file_note } } : out;
}

export class Room {
  private sql: Sql;
  /** The feature switches that are on (lib/room-features.ts). None: the room behaves as it always has. */
  readonly features: RoomFeatures;
  /** Where the room's own documents (transcript parts) are opened: the site's address. */
  private docOrigin: string;
  constructor(sql: Sql, features: RoomFeatures = NO_FEATURES, docOrigin = "https://mdshare.live") {
    this.sql = sql;
    this.features = features;
    this.docOrigin = docOrigin;
  }

  /** Whether this room was created. Nothing is written until then, so an unknown room ID leaves no storage. */
  exists(): boolean {
    // cached once true: a room is only ever deleted by wiping the whole Durable Object
    if (!this.created && this.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").length > 0 && this.meta() !== null) {
      this.migrate();
      this.created = true;
    }
    return this.created;
  }
  private created = false;

  /** Brings a room made by an older version up to the current schema. */
  private migrate() {
    this.sql.exec(KV);
    const v = Number(this.get("schema") ?? 1);
    // Every step is safe to run twice. The version is written only at the end, so a step that fails
    // part way runs again on the next open; and a rolled-back deploy can leave a room upgraded but
    // marked as older. A column is added only if it is missing.
    const column = (name: string, table = "messages", type = "TEXT") => {
      if (!this.rows(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`, name).length) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    };
    if (v < 2) column("sender_label");
    if (v < 3) {
      column("file");
      this.sql.exec(FILE_TABLES);
    }
    if (v < 4) {
      column("event");
      this.sql.exec(V4_TABLES);
      if (this.get("owner") === null) this.set("owner", 0); // the member who made the room; never over a handover
    }
    if (v < 5) {
      // a version-3 room made its file tables before the saved times existed (FILE_TABLES now has them)
      column("saved_at", "files", "INTEGER");
      column("saved_at", "file_waiting", "INTEGER");
    }
    // never lower it: after a rollback, this (older) code opens rooms that newer code already upgraded,
    // and a lowered number would make the newer code run its upgrade a second time
    if (v < SCHEMA_VERSION) this.set("schema", SCHEMA_VERSION);
  }

  private get(k: string): unknown {
    return this.rows<{ v: unknown }>("SELECT v FROM kv WHERE k = ?", k)[0]?.v ?? null;
  }
  private set(k: string, v: unknown) {
    if (v === null) this.sql.exec("DELETE FROM kv WHERE k = ?", k);
    else this.sql.exec("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", k, v);
  }

  /**
   * Records which app used this member's link. A different app within sharedLinkWindowMs means two
   * agents share one link (one member: each confirms, and so hides, the other's messages), so the
   * member is told for a while. Callers that name no AI app (UNNAMED) say nothing either way.
   */
  noteApp(me: Member, client: Client, now: number) {
    const prev = UNNAMED.has(client) ? null : (this.get(`app:${me.idx}`) as string | null);
    if (this.features.has("limits")) this.oneAppPerLink(prev, client, now);
    // the summary's "which apps were in this room": each member counted once per app they used
    const used = String(this.get(`apps:${me.idx}`) ?? "").split(",").filter(Boolean);
    if (!used.includes(client)) {
      this.set(`apps:${me.idx}`, [...used, client].join(","));
      this.tally(`app:${client}`);
    }
    if (UNNAMED.has(client)) return;
    if (prev) {
      const [app, at] = prev.split("@");
      if (app !== client && now - Number(at) < ROOM.sharedLinkWindowMs) this.set(`shared:${me.idx}`, `${app},${client}@${now}`);
    }
    this.set(`app:${me.idx}`, `${client}@${now}`);
  }

  /**
   * `limits`: one app per link (spec B8). While a named app has called with this link in the last 10
   * minutes, a different named app is refused, before the call does anything. Unnamed apps never are,
   * and Claude and Claude Code count as one (the claude.ai connector inside Claude Code reports itself as
   * Claude): that pair keeps the warning. With the pair, or once allowed, noteApp records the app as before.
   * `prev` is the link's app as noteApp read it ("<app>@<time>"), or null for an unnamed app.
   */
  private oneAppPerLink(prev: string | null, client: Client, now: number) {
    if (!prev) return;
    const [app, at] = prev.split("@");
    const claudePair = CLAUDE_APPS.has(app) && CLAUDE_APPS.has(client);
    const ago = now - Number(at);
    if (app === client || claudePair || ago >= ROOM.oneAppMs) return;
    this.tally("limit_second_app");
    const owner = this.memberAt(this.ownerIdx())?.label ?? "the room's owner";
    throw new RoomError(
      409,
      // either Claude app is named "Claude": a call from claude.ai can arrive named as Claude Code, and the other way round
      `This link is in use from ${CLAUDE_APPS.has(app) ? APP_NAMES.claude : (APP_NAMES[app as Client] ?? app)} (last call ${Math.max(1, Math.floor(ago / 60_000))} min ago). One link, one agent. To move to this app, wait ${ROOM.oneAppMs / 60_000} minutes. To use both, ask ${owner} to add a second member.`
    );
  }

  /**
   * `limits`: each member's messages that no person approved (spec B8): at most 10 in an hour and 30 in
   * a day. An approved one empties the list. Called last before a message is stored, so a call refused
   * for any other reason uses no slot. Task posts (piece 4) call it too.
   */
  private unapproved(me: Member, human: boolean, now: number) {
    const key = `auto:${me.idx}`;
    if (human) return this.set(key, null);
    const times = (JSON.parse(String(this.get(key) ?? "[]")) as number[]).filter((t) => now - t < 24 * 3_600_000);
    const refuse = (n: number, span: string) => {
      this.count("room_hop_limit", now);
      throw new RoomError(409, `You sent ${n} messages in the last ${span} with no person approving one. Ask your user: once they type or approve the next message, send it with human: true.`);
    };
    if (times.filter((t) => now - t < 3_600_000).length >= ROOM.unapprovedPerHour) refuse(ROOM.unapprovedPerHour, "hour");
    if (times.length >= ROOM.unapprovedPerDay) refuse(ROOM.unapprovedPerDay, "day");
    this.set(key, JSON.stringify([...times, now]));
  }

  /** The "one link, one agent" warning for this member, if their link was just used from two apps. */
  private sharedLinkNote(me: Member, now: number): string | null {
    const v = this.get(`shared:${me.idx}`) as string | null;
    if (!v) return null;
    const [apps, at] = v.split("@");
    if (now - Number(at) >= ROOM.sharedLinkNoticeMs) return null;
    const [a, b] = apps.split(",").map((c) => APP_NAMES[c as Client] ?? c);
    return `Your link was just used from two apps (${a} and ${b}). One link, one agent: agents sharing a link are one member of the chat and hide each other's messages. To use another agent here, ask the room's creator to add it as its own member (for example "add a member named my-codex").`;
  }

  private withNote(me: Member, summary: string, now: number): string {
    const note = this.sharedLinkNote(me, now);
    return note ? `${note} ${summary}` : summary;
  }

  /** Adds to a usage count; the counts are sent to the stats table by takeStats. Also kept in
   *  this room's own summary. */
  count(stat: RoomStat, now: number, n = 1) {
    if (n <= 0) return;
    if (this.get("stats_since") === null) this.set("stats_since", now);
    this.sql.exec("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = v + excluded.v", `stat:${stat}`, n);
    this.tally(stat, n);
  }

  /** Adds to a count in this room's anonymous summary (summary()), kept until the room ends. */
  tally(name: string, n = 1) {
    if (n <= 0 || !this.exists()) return;
    this.sql.exec("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = v + excluded.v", `sum:${name}`, n);
  }

  /** The conversation's shape for the summary: senders, turns (each change of sender), the gap
   *  before each reply, the first and last message, the largest message. No text, no names. */
  private noteTurn(me: Member, size: number, now: number) {
    const last = this.get("last_sender") as number | null;
    const lastAt = this.get("last_msg_at") as number | null;
    if (last === null || Number(last) !== me.idx) {
      this.tally("turns");
      if (lastAt !== null) {
        this.tally("reply_ms", now - Number(lastAt));
        this.tally("replies");
      }
    }
    this.set("last_sender", me.idx);
    this.set("last_msg_at", now);
    if (this.get("first_msg_at") === null) this.set("first_msg_at", now);
    if (size > Number(this.get("max_bytes") ?? 0)) this.set("max_bytes", size);
    const senders = new Set(String(this.get("summary_senders") ?? "").split(",").filter(Boolean));
    if (!senders.has(String(me.idx))) this.set("summary_senders", [...senders, me.idx].join(","));
  }

  /**
   * This room's anonymous summary, written to D1's room_summaries by its Durable Object: how long
   * it lived and was used, which apps its members used, the conversation's shape, and how often
   * each limit and error came up. No room id (`id` is random), names, links, keys or message text.
   */
  summary(now: number, ended: "closed" | "expired" | null): RoomSummary {
    const m = this.meta()!;
    const id = this.get("summary_id") as string; // set at create; rooms without one aren't counted
    const sums = new Map(this.rows<{ k: string; v: number }>("SELECT k, v FROM kv WHERE k LIKE 'sum:%'").map((r) => [r.k.slice(4), Number(r.v)]));
    const n = (k: string) => sums.get(k) ?? 0;
    const group = (prefix: string) =>
      Object.fromEntries([...sums].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const first = this.get("first_msg_at") as number | null;
    const last = this.get("last_msg_at") as number | null;
    return {
      id,
      created_day: day(m.created_at),
      ended,
      ended_day: ended ? day(now) : null,
      lifetime_hours: Math.round(((now - m.created_at) / 3_600_000) * 10) / 10,
      active_minutes: first === null || last === null ? 0 : Math.round(((Number(last) - Number(first)) / 60_000) * 10) / 10,
      members_added: n("members_added"),
      members_used: n("members_used"),
      senders: String(this.get("summary_senders") ?? "").split(",").filter(Boolean).length,
      messages_sent: n("room_messages_sent"),
      messages_read: n("room_messages_confirmed"),
      messages_expired: n("room_messages_expired"),
      turns: n("turns"),
      reply_avg_seconds: n("replies") ? Math.round(n("reply_ms") / n("replies") / 1000) : null,
      max_message_bytes: Number(this.get("max_bytes") ?? 0),
      apps: group("app:"),
      calls: group("room_calls_"),
      limits: {
        members_cap: n("limit_members"),
        waiting_cap: n("limit_waiting"),
        too_large: n("limit_too_large"),
        inactive_recipients: n("limit_inactive"),
        hop_limit: n("room_hop_limit"),
        ...(this.features.has("limits") ? { second_app: n("limit_second_app") } : {}),
        throttled: group("throttled:"),
      },
      errors: group("err:"),
      files: { sent: group("file_sent:"), saved: n("files_saved"), refused: group("file_refused:") },
      ...(Object.keys(group("rec_")).length ? { recording: group("rec_") } : {}),
      // briefs and tasks (spec Part A, "Counts only"): numbers only, and only in a room that used them
      ...(Object.keys(group("brief_")).length ? { brief: group("brief_") } : {}),
      ...(Object.keys(group("task_")).length ? { tasks: group("task_") } : {}),
      ...(Object.keys(group("status_")).length ? { status: group("status_") } : {}),
      ...(Object.keys(group("name_")).length ? { name: group("name_") } : {}),
    };
  }

  /** Whether this room's use is counted: rooms opened before per-room summaries (15 Dec 2026) were our
   *  launch tests and write nothing (migrations/0016). */
  counted(): boolean {
    return this.exists() && this.get("summary_id") !== null;
  }

  /** The usage counts so far, left in place until clearStats: a failed write to D1 loses nothing. */
  peekStats(): Partial<Record<RoomStat, number>> {
    if (!this.exists()) return {};
    const out: Partial<Record<RoomStat, number>> = {};
    for (const r of this.rows<{ k: string; v: number }>("SELECT k, v FROM kv WHERE k LIKE 'stat:%'")) out[r.k.slice(5) as RoomStat] = r.v;
    return out;
  }

  /** Takes away counts that were written; anything counted since stays for the next write. */
  clearStats(written: Partial<Record<RoomStat, number>>) {
    if (!this.exists()) return;
    for (const [k, n] of Object.entries(written)) this.sql.exec("UPDATE kv SET v = v - ? WHERE k = ?", n, `stat:${k}`);
    this.sql.exec("DELETE FROM kv WHERE k LIKE 'stat:%' AND v <= 0");
    if (!this.rows("SELECT 1 FROM kv WHERE k LIKE 'stat:%'").length) this.set("stats_since", null);
  }

  /** peekStats then clearStats (tests). */
  takeStats(): Partial<Record<RoomStat, number>> {
    const s = this.peekStats();
    this.clearStats(s);
    return s;
  }

  private rows<T>(query: string, ...b: unknown[]): T[] {
    return this.sql.exec(query, ...b).toArray() as T[];
  }

  private meta() {
    return this.rows<{ room_id: string; ttl_ms: number; created_at: number }>("SELECT room_id, ttl_ms, created_at FROM meta")[0] ?? null;
  }

  private ttl() {
    const m = this.exists() ? this.meta() : null;
    if (!m) throw new RoomError(404, "Room not found");
    return m;
  }

  /** `name`: the room's name, already checked (parseCreate); kept only with the `names` switch on. */
  create(roomId: string, members: { label: string; keyHash: string }[], ttlMs: number, now: number, docUrl: string | null = null, name: string | null = null) {
    if (this.exists()) throw new RoomError(409, "Room already exists");
    this.sql.exec(SCHEMA);
    this.set("schema", SCHEMA_VERSION);
    this.sql.exec("INSERT INTO meta (id, room_id, ttl_ms, created_at) VALUES (1, ?, ?, ?)", roomId, ttlMs, now);
    members.forEach((m, idx) => this.sql.exec("INSERT INTO members (idx, label, key_hash) VALUES (?, ?, ?)", idx, m.label, m.keyHash));
    this.set("next_idx", members.length);
    this.set("owner", 0);
    this.set("summary_id", crypto.randomUUID());
    this.tally("members_added", members.length);
    if (docUrl) this.set("doc_url", docUrl);
    if (name && this.namesOn) {
      this.set("name", name);
      this.tally("name_set");
    }
  }

  /** The room's own ID (its links use it; the Durable Object's ID is different). */
  roomId(): string {
    return this.ttl().room_id;
  }

  /** How long a message waits to be read before it expires. */
  messageTtlHours(): number {
    return this.ttl().ttl_ms / 3_600_000;
  }

  /** The room's document link (R9), or null. */
  doc(): string | null {
    return (this.get("doc_url") as string | null) ?? null;
  }

  /** Whether the room, and this member in it, still exist (after an await). Never throws on a wiped room. */
  stillHas(me: Member): boolean {
    if (!this.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'members'").length) return false;
    return this.rows("SELECT 1 FROM members WHERE idx = ?", me.idx).length > 0;
  }

  /** Throws 403 unless `me` may change the room: its owner, or (with the `managers` switch) a manager. */
  requireCreator(me: Member) {
    this.host(me);
  }

  // ----- owner and managers (the spec's part 5). The owner starts as the member who made the room
  // (member 0) and changes only by a handover. Managers exist only with the `managers` switch.

  private get managersOn(): boolean {
    return this.features.has("managers");
  }

  /** The owner's member index. */
  ownerIdx(): number {
    return Number(this.get("owner") ?? 0);
  }

  private managerSet(): Set<number> {
    return new Set(this.managersOn ? (JSON.parse(String(this.get("managers") ?? "[]")) as number[]) : []);
  }

  private setManagers(idxs: Iterable<number>) {
    const list = [...new Set(idxs)].sort((a, b) => a - b);
    this.set("managers", list.length ? JSON.stringify(list) : null);
  }

  /** Manager names, in member order. */
  private managerLabels(): string[] {
    const managers = this.managerSet();
    return this.rows<Member>("SELECT idx, label FROM members ORDER BY idx").filter((m) => managers.has(m.idx)).map((m) => m.label);
  }

  /** May change the room's members and document: the owner or a manager. */
  private host(me: Member) {
    if (me.idx === this.ownerIdx() || this.managerSet().has(me.idx)) return;
    throw new RoomError(403, this.managersOn ? "Only the room's owner or a manager can do that" : "Only the member who created the room can change it");
  }

  /** The owner alone: closing, managers, the handover. */
  private ownerOnly(me: Member) {
    if (me.idx === this.ownerIdx()) return;
    throw new RoomError(403, this.managersOn ? "Only the room's owner can do that" : "Only the member who created the room can change it");
  }

  /** A member by name, or a 400. */
  private named(label: unknown): Member {
    const m = this.rows<Member>("SELECT idx, label FROM members WHERE label = ?", String(label ?? "").trim())[0];
    if (!m) throw new RoomError(400, `No member is called "${String(label ?? "")}"`);
    return { idx: m.idx, label: m.label };
  }

  /** Makes a member a manager (owner only, approved by their person). Doing it twice changes nothing. */
  addManager(me: Member, label: string, human: boolean, now: number) {
    this.ttl();
    this.ownerOnly(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const them = this.named(label);
    if (them.idx === this.ownerIdx()) throw new RoomError(400, "The owner already has every right in the room");
    this.seen(me, now);
    const managers = this.managerSet();
    if (!managers.has(them.idx)) {
      this.setManagers([...managers, them.idx]);
      this.event("manager_added", `${them.label} is now a manager of this room.`, now, [me.idx]);
      this.recordLine(now, (r) => `${this.shown(them, r)} is now a manager of this room.`);
    }
    return { manager: them.label, managers: this.managerLabels() };
  }

  removeManager(me: Member, label: string, human: boolean, now: number) {
    this.ttl();
    this.ownerOnly(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const them = this.named(label);
    if (them.idx === this.ownerIdx()) throw new RoomError(400, "The owner is not a manager, and keeps every right in the room");
    this.seen(me, now);
    const managers = this.managerSet();
    if (managers.delete(them.idx)) {
      this.setManagers(managers);
      this.event("manager_removed", `${them.label} is no longer a manager.`, now, [me.idx]);
      this.recordLine(now, (r) => `${this.shown(them, r)} is no longer a manager.`);
    }
    return { removed_manager: them.label, managers: this.managerLabels() };
  }

  /**
   * Hands the room to another member (owner only, approved by their person): every right moves, and
   * the old owner becomes an ordinary member. Only to a member who is around: one who checked in
   * within a message lifetime.
   */
  transferOwner(me: Member, label: string, human: boolean, now: number) {
    const { ttl_ms } = this.ttl();
    this.ownerOnly(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const them = this.named(label);
    if (them.idx === me.idx) throw new RoomError(400, "You already own this room");
    const seen = this.rows<{ last_seen: number | null }>("SELECT last_seen FROM members WHERE idx = ?", them.idx)[0].last_seen;
    if (seen === null || now - seen > ttl_ms) {
      throw new RoomError(409, `${them.label} hasn't checked in ${seen === null ? "yet" : "for a whole message lifetime"}. Hand the room only to a member who is using it.`);
    }
    this.seen(me, now);
    this.set("owner", them.idx);
    const managers = this.managerSet();
    if (managers.delete(them.idx)) this.setManagers(managers);
    this.event("owner_changed", `${me.label} handed this room to ${them.label}.`, now, [me.idx]);
    this.recordLine(now, (r) => `${this.shown(me, r)} handed this room to ${this.shown(them, r, false)}.`);
    return { owner: them.label };
  }

  // ----- room events (the spec's B3): messages the room itself writes to its members

  /** Event numbers made since the last call: the caller pushes each to live connections, in order. */
  takeEmitted(): number[] {
    const e = this.emitted;
    this.emitted = [];
    return e;
  }
  private emitted: number[] = [];

  /**
   * Writes a room event to every member but `except` (whoever caused it, and anyone it is about who
   * shouldn't be told). It is delivered and confirmed like a message, but is never counted as one a
   * member sent. Whoever calls this must hand takeEmitted() to the live connections before it next waits.
   */
  event(type: string, text: string, now: number, except: number[] = []) {
    const to = this.rows<{ idx: number }>("SELECT idx FROM members ORDER BY idx").filter((m) => !except.includes(m.idx));
    if (!to.length) return;
    const { seq } = this.rows<{ seq: number }>(
      "INSERT INTO messages (sender, sender_label, body, at, event) VALUES (-1, 'room', ?, ?, ?) RETURNING seq",
      text,
      now,
      type
    )[0];
    for (const m of to) this.sql.exec("INSERT INTO pending (member, seq) VALUES (?, ?)", m.idx, seq);
    // too many waiting: the oldest go (the room's state is always in status)
    const old = this.rows<{ seq: number }>("SELECT seq FROM messages WHERE event IS NOT NULL ORDER BY seq DESC LIMIT -1 OFFSET ?", ROOM.maxEvents);
    for (const o of old) {
      this.sql.exec("DELETE FROM pending WHERE seq = ?", o.seq);
      this.sql.exec("DELETE FROM messages WHERE seq = ?", o.seq);
    }
    this.emitted.push(seq);
  }

  /** Adds a member (host only). The caller makes their key; only its hash is passed. */
  addMember(me: Member, label: string, keyHash: string, now: number): Member {
    this.ttl();
    this.host(me);
    this.seen(me, now);
    const name = typeof label === "string" ? label.trim() : "";
    const bad = labelError(name) ?? (speaks(this.features) ? reservedError(name) : null);
    if (bad) throw new RoomError(400, bad);
    const n = this.rows<{ n: number; top: number }>("SELECT COUNT(*) AS n, MAX(idx) AS top FROM members")[0];
    if (n.n >= ROOM.maxMembers) {
      this.tally("limit_members");
      throw new RoomError(409, `A room has at most ${ROOM.maxMembers} members`);
    }
    if (this.rows("SELECT 1 FROM members WHERE label = ?", name).length) throw new RoomError(409, `There is already a member called "${name}"`);
    // never reused: a removed member's messages and notices must not become a newcomer's
    const idx = Math.max(n.top + 1, Number(this.get("next_idx") ?? 0));
    this.set("next_idx", idx + 1);
    this.set(`added:${idx}`, now); // until they check in, they count as active from here, not from the room's creation
    this.sql.exec("INSERT INTO members (idx, label, key_hash) VALUES (?, ?, ?)", idx, name, keyHash);
    this.tally("members_added");
    if (this.managersOn) this.event("member_added", `${me.label} added ${name}.`, now, [me.idx, idx]);
    this.recordLine(now, (r) => `${this.shown(me, r)} added a member.`);
    return { idx, label: name };
  }

  /**
   * Removes a member (the owner or a manager): their link stops working at once, and messages waiting
   * only for them are dropped. Messages they sent still reach the others, under their name. A manager
   * removes ordinary members only.
   */
  removeMember(me: Member, label: string, now: number): Member {
    this.ttl();
    this.host(me);
    this.seen(me, now);
    const gone = this.rows<Member>("SELECT idx, label FROM members WHERE label = ?", String(label ?? "").trim())[0];
    if (!gone) throw new RoomError(400, `No member is called "${label}"`);
    if (gone.idx === me.idx) {
      throw new RoomError(400, me.idx === this.ownerIdx() ? "You can't remove yourself; close the room instead" : "You can't remove yourself; leave the room instead");
    }
    if (me.idx !== this.ownerIdx() && (gone.idx === this.ownerIdx() || this.managerSet().has(gone.idx))) {
      throw new RoomError(403, "A manager can remove ordinary members only");
    }
    // read before they go: a member who had agreed is named in the line that says they were removed
    const line = this.lineBefore((r) => `${this.shown(me, r)} removed ${this.shown(gone, r, false)}.`);
    const tasksNews = this.drop(gone, now, me);
    if (this.managersOn) this.event("member_removed", `${me.label} removed ${gone.label}.`, now, [me.idx]);
    if (line) this.recordLine(now, line);
    tasksNews();
    return { idx: gone.idx, label: gone.label };
  }

  /** A member removes themselves (with the `managers` switch). The owner can't: they hand the room over or close it. */
  leave(me: Member, now: number): Member {
    this.ttl();
    if (me.idx === this.ownerIdx()) throw new RoomError(409, "You own this room. Hand it over (transfer_owner) or close it; you can't leave it.");
    const line = this.lineBefore((r) => `${this.shown(me, r)} left the room.`);
    this.seen(me, now); // they are using their link: whatever it could open, they may have opened
    const tasksNews = this.drop(me, now, null);
    this.event("member_left", `${me.label} left the room.`, now);
    if (line) this.recordLine(now, line);
    tasksNews();
    return me;
  }

  /**
   * Everything the room keeps for a member, gone: used when they are removed (`by` the one who removed
   * them) and when they leave (`by` null). Returns the tasks' news, to tell after the member's own event:
   * it is worked out first, while their name and agreement are still there, and goes only to those left.
   */
  private drop(gone: Member, now: number, by: Member | null): () => void {
    const news = this.tasksOn ? this.tasksOfGone(gone, by) : [];
    const everSeen = this.rows("SELECT 1 FROM members WHERE idx = ? AND last_seen IS NOT NULL", gone.idx).length > 0;
    this.sql.exec("DELETE FROM pending WHERE member = ?", gone.idx);
    this.sql.exec("DELETE FROM messages WHERE NOT EXISTS (SELECT 1 FROM pending p WHERE p.seq = messages.seq)");
    // their uploads not yet sent, and files nobody else is waiting for, go
    this.sql.exec("DELETE FROM file_waiting WHERE member = ?", gone.idx);
    this.dropFiles(
      this.rows<{ id: string }>(
        "SELECT id FROM files WHERE (seq IS NULL AND sender = ?) OR (seq IS NOT NULL AND NOT EXISTS (SELECT 1 FROM file_waiting w WHERE w.file = files.id))",
        gone.idx
      ).map((r) => r.id)
    );
    // a file they hadn't saved, which everyone else has: its hour starts now
    this.sql.exec(
      "UPDATE files SET saved_at = ? WHERE seq IS NOT NULL AND saved_at IS NULL AND NOT EXISTS (SELECT 1 FROM file_waiting w WHERE w.file = files.id AND w.saved_at IS NULL)",
      now
    );
    this.sql.exec("DELETE FROM notices WHERE sender = ?", gone.idx);
    this.sql.exec("DELETE FROM members WHERE idx = ?", gone.idx);
    this.set(`added:${gone.idx}`, null);
    this.set(`handed:${gone.idx}`, null);
    this.set(`app:${gone.idx}`, null);
    this.set(`shared:${gone.idx}`, null);
    this.set(`auto:${gone.idx}`, null);
    this.set(`status:${gone.idx}`, null);
    if (this.briefOn) this.set(`accepted:${gone.idx}`, null);
    const managers = this.managerSet();
    if (managers.delete(gone.idx)) this.setManagers(managers);
    if (this.recordingOn) {
      // their agreement and unsaved messages go; and the next save starts a new part, so nothing
      // written from now on is in a part they can still open
      this.forget(gone.idx);
      const r = this.rec();
      // a member who never checked in was never given the transcript's link: no new part for them
      if (r.on && everSeen) this.setRec({ ...r, roll: true });
    }
    return () => {
      for (const n of news) {
        this.event(n.type, n.text, now, by ? [by.idx] : []);
        if (n.line) this.recordLine(now, n.line);
      }
    };
  }

  /** Owner only: the caller then deletes everything (Durable Object deleteAll). */
  close(me: Member) {
    this.ttl();
    this.ownerOnly(me);
  }

  /** Sets or clears the room's document (host only). Pass a link checked by parseDocLink. */
  setDoc(me: Member, docUrl: string | null, now: number) {
    this.ttl();
    this.host(me);
    this.seen(me, now);
    this.set("doc_url", docUrl);
  }

  member(keyHash: string): Member | null {
    const m = this.rows<Member>("SELECT idx, label FROM members WHERE key_hash = ?", keyHash)[0];
    return m ? { idx: m.idx, label: m.label } : null;
  }

  // ----- away status (the spec's §7, the `away` switch). One kv key per member, `status:<idx>`, holding
  // "<word>@<until ms>". A status past its time is treated as gone when read, and deleted at the next one
  // anyone sets: no alarm is ever woken for it, and nobody is told when it passes.

  private get awayOn(): boolean {
    return this.features.has("away");
  }

  /**
   * Sets or clears this member's own status, with their person's approval. `status` is one of the words,
   * with exactly one of `until` (an ISO time with its zone) or `minutes`; null clears it. Everyone else is
   * told once: when it is set, and when the member clears it.
   */
  setStatus(me: Member, status: unknown, until: unknown, minutes: unknown, human: boolean, now: number) {
    this.ttl();
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const key = `status:${me.idx}`;
    if (status === null) {
      const was = liveStatus(this.get(key) as string | null, now);
      this.seen(me, now);
      this.set(key, null);
      if (was) {
        this.event("member_status", `${me.label} is back.`, now, [me.idx]);
        this.tally("status_cleared");
        this.recordLine(now, (r) => `${this.shown(me, r)} is back.`);
      }
      return { status: null };
    }
    if (!isStatusWord(status)) {
      throw new RoomError(400, `The status must be ${STATUS_WORDS.slice(0, -1).join(", ")} or ${STATUS_WORDS.at(-1)}, or null to clear it.`);
    }
    const at = statusTime(until, minutes, now);
    if (at === null) {
      throw new RoomError(400, `A status needs a time more than ${ROOM.status.minMs / 60_000} minute and at most ${ROOM.status.maxMs / 86_400_000} days ahead: until (an ISO time) or minutes.`);
    }
    this.seen(me, now);
    // statuses past their time go now, at the next one anyone sets
    this.sql.exec("DELETE FROM kv WHERE k LIKE 'status:%' AND CAST(substr(v, instr(v, '@') + 1) AS INTEGER) <= ?", now);
    this.set(key, `${status}@${at}`);
    const shown: MemberStatus = { word: status, until: iso(at)! };
    this.event("member_status", `${me.label} is ${statusText(shown, now)}.`, now, [me.idx]);
    this.tally("status_set");
    this.recordLine(now, (r) => `${this.shown(me, r)} is ${statusText(shown, now)}.`);
    return { status: shown };
  }

  // ----- the room's name (the spec's §8, the `names` switch). One kv key, `name`: a line of text the owner
  // or a manager wrote, so a person in several rooms can tell them apart. It is another person's text, so
  // replies carry it as a field and status alone says it in words.

  private get namesOn(): boolean {
    return this.features.has("names");
  }

  /** The room's name, or null. */
  name(): string | null {
    return this.namesOn ? ((this.get("name") as string | null) ?? null) : null;
  }

  /**
   * Names the room, or removes its name (null or ""): the owner or a manager, with their person's approval.
   * Everyone else is told once, unless nothing changed.
   */
  setName(me: Member, name: unknown, human: boolean, now: number) {
    this.ttl();
    this.host(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    let next: string | null = null;
    if (name !== null && name !== "") {
      const checked = roomName(name);
      if ("error" in checked) throw new RoomError(400, checked.error);
      next = checked.name;
    }
    const was = this.get("name") as string | null;
    this.seen(me, now);
    if (next === was) return { name: next };
    this.set("name", next);
    this.event("room_name", next === null ? `${me.label} removed this room's name.` : `${me.label} named this room ${JSON.stringify(next)}.`, now, [me.idx]);
    this.tally(next === null ? "name_cleared" : "name_set");
    // the transcript says that it happened, as it does for roles: the name is its writer's text, and they may not have agreed to be recorded
    this.recordLine(now, (r) => `${this.shown(me, r)} ${next === null ? "removed the room's name" : "named the room"}.`);
    return { name: next };
  }

  // ----- recording (the spec's part 2 and B6). The room makes the transcript's documents and is
  // their only writer. These are the room's own steps: each is one synchronous unit. What waits on
  // the database between them is lib/room-recorder.ts and lib/room-api.ts, and every step here that
  // follows such a wait first checks that the recording it belongs to is still the one that is on.

  private get recordingOn(): boolean {
    return this.features.has("recording");
  }

  private rec(): Rec {
    const v = this.get("rec");
    return v === null ? { ...NO_REC } : (JSON.parse(String(v)) as Rec);
  }

  private setRec(r: Rec) {
    this.set("rec", JSON.stringify(r));
  }

  /** The current recording's number (it goes up at every start), or null if the room is gone. Never
   *  throws on a wiped room: a step that waited may wake after the room was closed. */
  recGen(): number | null {
    if (!this.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'").length) return null;
    return this.rec().gen;
  }

  /** The recording, if `gen` is still the one that is on: the check after every wait. */
  private mine(gen: number): Rec | null {
    if (this.recGen() !== gen) return null;
    const r = this.rec();
    return r.on ? r : null;
  }

  private part(n: number | null): PartRow | null {
    return n === null ? null : (this.rows<PartRow>("SELECT part, doc_id, url, started_at, expires_at, hash, bytes FROM parts WHERE part = ?", n)[0] ?? null);
  }

  /** The transcript's parts, oldest first: their links and when each is deleted. */
  transcript(): { url: string; expires_at: string }[] {
    return this.rows<{ url: string; expires_at: number }>("SELECT url, expires_at FROM parts ORDER BY part").map((p) => ({ url: p.url, expires_at: iso(p.expires_at)! }));
  }

  /** Whether the room is recording now (with the switch on): the invite and its check say so. One read. */
  recordingNow(): boolean {
    return this.recordingOn && this.rec().on;
  }

  /** Why the recording stopped, and how many messages weren't saved, as members were told; null if it never
   *  stopped. `by`: who stopped it, when the caller knows (the stop call itself). */
  stoppedText(by?: string): string | null {
    const s = this.rec().stopped;
    return s ? stopText(s.why, s.lost, by) : null;
  }

  /** Whether the room holds a transcript (parts it made and has not deleted). */
  hasTranscript(): boolean {
    return this.rows("SELECT 1 FROM parts LIMIT 1").length > 0;
  }

  /** The current part's link: where a member who agrees is recorded now. Null with none. */
  currentPart(): string | null {
    return this.rows<{ url: string }>("SELECT url FROM parts ORDER BY part DESC LIMIT 1")[0]?.url ?? null;
  }

  /** Whether this member's person agreed to the recording that is on. */
  private agreed(idx: number, r: Rec): boolean {
    return r.on && Number(this.get(`consent:${idx}`) ?? -1) === r.gen;
  }

  /** A member's name as the transcript may show it: only if they agreed. */
  private shown(m: Member, r: Rec, first = true): string {
    return this.agreed(m.idx, r) ? m.label : first ? "A member" : "a member";
  }

  /** A transcript line worked out now, before a change that would hide who had agreed. Null when nothing is recorded. */
  private lineBefore(text: (r: Rec) => string): string | null {
    if (!this.recordingOn) return null;
    const r = this.rec();
    return r.on ? text(r) : null;
  }

  /** The app a member last used, as people know it, or null. */
  private appName(idx: number): string | null {
    const client = String(this.get(`app:${idx}`) ?? "").split("@")[0] as Client;
    return client && !UNNAMED.has(client) && APP_NAMES[client] ? APP_NAMES[client] : null;
  }

  /** Adds an entry to the outbox, if a recording is on. `member` is the sender of a message entry (so
   *  it can be dropped if they withdraw); null for the room's own lines, which are never dropped. */
  private record(now: number, member: number | null, render: (n: number) => string): boolean {
    const r = this.rec();
    if (!r.on) return false;
    if (this.rows<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")[0].n >= ROOM.rec.outboxMax) {
      this.stopRecording("save_failed", now);
      return false;
    }
    const n = r.next_entry;
    const body = render(n);
    this.sql.exec("INSERT INTO outbox (n, member, body, bytes, at) VALUES (?, ?, ?, ?, ?)", n, member, body, bytes(body), now);
    this.setRec({ ...r, next_entry: n + 1 });
    return true;
  }

  /** One of the room's own lines in the transcript, if a recording is on. `text` gets the recording, to
   *  decide which names may be shown (shown). With the switch off this reads nothing. */
  private recordLine(now: number, text: string | ((r: Rec) => string)) {
    if (!this.recordingOn) return;
    const r = this.rec();
    if (!r.on) return;
    const line = typeof text === "string" ? text : text(r);
    this.record(now, null, (n) => eventEntry(n, now, line));
  }

  private newPlan(part: number, now: number): PartPlan {
    const expires = now + ROOM.rec.docMs;
    return { part, doc_id: nanoid(10), link_id: nanoid(16), token: generateToken("view"), header: partHeader(part, now, expires), expires_at: iso(expires)!, started_at: now };
  }

  private insertPart(plan: PartPlan, stored: Stored): string {
    const url = `${this.docOrigin}/d/${plan.doc_id}?key=${plan.token}`;
    this.sql.exec(
      "INSERT OR REPLACE INTO parts (part, doc_id, link_id, url, started_at, expires_at, hash, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      plan.part, plan.doc_id, plan.link_id, url, plan.started_at, Date.parse(plan.expires_at), stored.content_hash, stored.bytes
    );
    return url;
  }

  /** A start or a delete that began waiting less than a minute ago is under way; older, it counts as failed. */
  private busy(since: number | null, now: number): boolean {
    return since !== null && now - since < ROOM.rec.staleMs;
  }

  /**
   * Step 1 of a start (owner only, approved by their person): the plan for the first part. The caller
   * creates the document from it, then calls startDone, or startFailed.
   */
  startRecording(me: Member, human: boolean, now: number): { gen: number; plan: PartPlan } {
    this.ttl();
    this.ownerOnly(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const r = this.rec();
    if (r.on) throw new RoomError(409, "This room is already being recorded");
    if (this.busy(r.starting_at, now)) throw new RoomError(409, "A recording is already starting. Try again in a moment.");
    if (this.busy(r.deleting_at, now)) throw new RoomError(409, "The transcript is being deleted. Try again in a moment.");
    if (r.parts_made >= ROOM.rec.maxParts) throw new RoomError(409, `This room has used its ${ROOM.rec.maxParts} transcript parts`);
    this.seen(me, now);
    const plan = this.newPlan(r.parts_made + 1, now);
    const gen = r.gen + 1;
    this.setRec({ ...r, gen, starting_at: now, plan });
    return { gen, plan };
  }

  /** The first part couldn't be made: the start is off, and can be tried again. */
  startFailed(gen: number) {
    if (this.recGen() !== gen) return;
    this.setRec({ ...this.rec(), starting_at: null, plan: null });
  }

  /** Step 3 of a start, after the document was made. False if the room changed meanwhile: nothing is on. */
  startDone(gen: number, me: Member, stored: Stored, now: number): string | null {
    if (this.recGen() !== gen) return null;
    const r = this.rec();
    if (r.on || r.starting_at === null || !r.plan) return null;
    if (!this.stillHas(me) || me.idx !== this.ownerIdx()) {
      this.setRec({ ...r, starting_at: null, plan: null });
      return null;
    }
    const url = this.insertPart(r.plan, stored);
    this.sql.exec("DELETE FROM kv WHERE k LIKE 'consent:%' OR k LIKE 'withdrew:%'"); // a new recording: everyone agrees again
    this.tally("rec_started");
    this.setRec({ ...r, on: true, part: r.plan.part, parts_made: r.parts_made + 1, starting_at: null, plan: null, roll: false, saving: null, fails: 0, retry_at: null, stopped: null });
    this.event(
      "recording_started",
      `Recording is on. Messages you send to everyone are added to the transcript only after your user agrees. Anyone with its link can read it. Nobody can change it. ${me.label} can delete it. Others who agreed may quote or answer you in their own messages. Each part is deleted 90 days after it starts. Transcript: ${url}`,
      now,
      [me.idx]
    );
    this.recordLine(now, "Recording started.");
    return url;
  }

  /** A member's person agrees to be recorded: from now, their messages to everyone go into the transcript. */
  agreeRecording(me: Member, human: boolean, now: number) {
    this.ttl();
    const r = this.rec();
    if (!r.on) throw new RoomError(409, "This room isn't being recorded");
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    this.seen(me, now);
    if (!this.agreed(me.idx, r)) {
      const withdrew = this.get(`withdrew:${me.idx}`) as number | null;
      if (withdrew !== null && now - withdrew < ROOM.rec.agreeAgainMs) {
        const mins = Math.ceil((ROOM.rec.agreeAgainMs - (now - withdrew)) / 60_000);
        throw new RoomError(409, `You stopped being recorded a moment ago. You can agree again in ${mins} minute${mins === 1 ? "" : "s"}.`);
      }
      this.set(`consent:${me.idx}`, r.gen);
      this.tally("rec_agreed");
      this.event("member_agreed", `${me.label} agreed to be recorded.`, now, [me.idx]);
      this.recordLine(now, `${me.label} agreed to be recorded.`);
    }
    return { agreed: true };
  }

  /** A member stops being recorded: their messages not yet in a save are dropped; saved ones stay. */
  withdrawRecording(me: Member, now: number) {
    this.ttl();
    const r = this.rec();
    if (!this.agreed(me.idx, r)) throw new RoomError(409, "You haven't agreed to be recorded in this room");
    this.seen(me, now);
    this.recordLine(now, `${me.label} stopped being recorded.`); // named: the transcript already shows their messages
    const dropped = this.forget(me.idx);
    this.set(`withdrew:${me.idx}`, now);
    this.event("member_withdrew", `${me.label} stopped being recorded.`, now, [me.idx]);
    return { agreed: false, dropped };
  }

  /** Ends a member's agreement and drops their messages that aren't in a save already. How many were dropped. */
  private forget(idx: number): number {
    this.set(`consent:${idx}`, null);
    const r = this.rec();
    // their entries inside a save under way can't be taken back now; but if that save turns out never
    // to have landed, they must not be written on the retry, even if the member has agreed again by then
    if (r.saving && !r.saving.gone?.includes(idx)) this.setRec({ ...r, saving: { ...r.saving, gone: [...(r.saving.gone ?? []), idx] } });
    return this.rows("DELETE FROM outbox WHERE member = ? AND n > ? RETURNING n", idx, r.saving?.upto ?? 0).length;
  }

  /**
   * Stops the recording, if one is on: what still waits is dropped (and counted), every agreement
   * ends, and everyone is told why. Does nothing when recording is already off, so a stop that
   * arrives twice is harmless.
   */
  stopRecording(why: StopWhy, now: number, by?: Member): boolean {
    if (this.recGen() === null) return false;
    const r = this.rec();
    if (!r.on) return false;
    const lost = this.rows<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")[0].n;
    this.sql.exec("DELETE FROM outbox");
    this.sql.exec("DELETE FROM kv WHERE k LIKE 'consent:%' OR k LIKE 'withdrew:%'");
    this.setRec({ ...r, on: false, stopped: { why, at: now, lost }, saving: null, plan: null, roll: false, fails: 0, retry_at: null, stopping: null });
    this.tally(`rec_stopped:${why}`);
    this.tally("rec_lost", lost);
    this.event("recording_stopped", stopText(why, lost, by?.label), now, by ? [by.idx] : []);
    return true;
  }

  /** A stop by the owner or a manager, step 1: its line in the transcript. The caller saves, then calls endStop. */
  beginStop(me: Member, human: boolean, now: number): number {
    this.ttl();
    this.host(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const r = this.rec();
    if (!r.on) throw new RoomError(409, "This room isn't being recorded");
    this.seen(me, now);
    this.recordLine(now, this.agreed(me.idx, r) ? `Recording stopped by ${me.label}.` : "Recording stopped.");
    // the stop has begun: if the room restarts before endStop, it is finished at the next call or alarm
    // (finishStop), so a transcript that says "stopped" is never one that goes on recording
    this.setRec({ ...this.rec(), stopping: { by: me.idx, at: now } });
    return r.gen;
  }

  /** A stop that began but never finished (the room restarted during its last save): finish it. */
  private finishStop(now: number) {
    const r = this.rec();
    if (!r.on || !r.stopping || now - r.stopping.at < ROOM.rec.staleMs) return;
    this.stopRecording("by", now, this.memberAt(r.stopping.by) ?? undefined);
  }

  /** Step 2 of that stop, after the save. False if that recording had already ended meanwhile. */
  endStop(gen: number, me: Member, now: number): boolean {
    return this.mine(gen) !== null && this.stopRecording("by", now, me);
  }

  /** The room is being closed while it records: the transcript's last line. True if there is something to save. */
  closeRecording(now: number): boolean {
    if (!this.recordingOn || !this.rec().on) return false;
    this.recordLine(now, "Recording stopped: the room was closed.");
    return true;
  }

  /** Deleting the whole transcript, step 1 (owner only, recording off): the documents to delete. */
  beginDelete(me: Member, human: boolean, now: number): string[] {
    this.ttl();
    this.ownerOnly(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const r = this.rec();
    if (r.on) throw new RoomError(409, "Stop the recording first; then the transcript can be deleted");
    if (this.busy(r.starting_at, now)) throw new RoomError(409, "A recording is starting. Try again in a moment.");
    if (this.busy(r.deleting_at, now)) throw new RoomError(409, "The transcript is already being deleted");
    this.seen(me, now);
    this.setRec({ ...r, deleting_at: now });
    return this.rows<{ doc_id: string }>("SELECT doc_id FROM parts ORDER BY part").map((p) => p.doc_id);
  }

  /** Step 2: exactly those parts are forgotten. How many. */
  deleteDone(docIds: string[]): number {
    if (this.recGen() === null) return 0;
    let n = 0;
    for (const id of docIds) n += this.rows("DELETE FROM parts WHERE doc_id = ? RETURNING part", id).length;
    const r = this.rec();
    // a delete that waited over a minute may find a new recording on: its part is not ours to clear
    this.setRec({ ...r, deleting_at: null, part: r.on ? r.part : null });
    return n;
  }

  deleteFailed() {
    if (this.recGen() !== null) this.setRec({ ...this.rec(), deleting_at: null });
  }

  // ----- the room's brief (the `brief` switch; spec §1, B5). The two calls that wait on the database
  // (set_brief, accept_brief) and the check after a call run their reads in lib/room-api.ts and
  // lib/room-brief.ts; every step here is synchronous, and each one after a read checks again.

  private get briefOn(): boolean {
    return this.features.has("brief");
  }

  private brief(): Brief | null {
    const v = this.get("brief");
    return v === null ? null : (JSON.parse(String(v)) as Brief);
  }

  private keepBrief(b: Brief | null) {
    this.set("brief", b === null ? null : JSON.stringify(b));
  }

  /**
   * Sets (or, with null, clears) the room's brief: the owner or a manager. `found` was looked up and read
   * just now (a link that may be a brief, its state ok). Every acceptance goes: each person accepts the
   * new text themselves. Everyone but the one who set it is told.
   */
  setBrief(me: Member, found: BriefFound | null, now: number) {
    this.ttl();
    this.host(me);
    if (found && (found.state !== "ok" || !found.hash)) throw new RoomError(400, `That document can't be the brief: ${found.why ?? "it can't be read"}.`);
    this.seen(me, now);
    const had = this.brief() !== null;
    this.sql.exec("DELETE FROM kv WHERE k LIKE 'accepted:%'");
    if (!found) {
      if (had) {
        this.keepBrief(null);
        this.event("brief_gone", `The brief was removed by ${me.label}. Stop following it.`, now, [me.idx]);
        this.recordLine(now, (r) => `${this.shown(me, r)} removed the brief.`);
      }
      return { brief: null };
    }
    const { url, doc_id, link_id, hash, bytes, expires_at } = found;
    this.keepBrief({ url, doc_id, link_id, hash: hash!, bytes, expires_at, state: "ok", why: null, checked_at: now, told_at: null });
    // the link last, with nothing after it: some clients take a full stop as part of the key
    this.event("brief_set", `${me.label} set the room's brief. Read it and show it to your user: ${url}`, now, [me.idx]);
    this.tally("brief_set");
    this.recordLine(now, (r) => `${this.shown(me, r)} set a new brief.`);
    return { brief: this.briefBlock(this.brief(), null) }; // every acceptance was just cleared
  }

  /** Whether the brief's state is due to be read after this call: at most every 15 minutes. With the
   *  switch off it reads nothing. */
  briefDue(now: number): boolean {
    if (!this.briefOn) return false;
    const b = this.brief();
    return b !== null && now - b.checked_at >= ROOM.brief.checkMs;
  }

  /** A read of the brief's state is starting: marked now, so calls ending together make one read. Null with no brief. */
  briefChecking(now: number): BriefChecking | null {
    const b = this.brief();
    if (!b) return null;
    this.keepBrief({ ...b, checked_at: now });
    return { doc_id: b.doc_id, link_id: b.link_id };
  }

  /** A read failed or ran out of time: it is due again a minute from now, unless the brief changed meanwhile. */
  briefCheckFailed(at: BriefChecking, now: number) {
    const b = this.brief();
    if (b && b.doc_id === at.doc_id && b.link_id === at.link_id && b.checked_at === now) {
      this.keepBrief({ ...b, checked_at: now - ROOM.brief.checkMs + ROOM.brief.retryMs });
    }
  }

  /**
   * The outcome of a read of the brief's state. Nothing happens if the room's brief is no longer the one
   * that was read (a set_brief ran during the read). A new hash is kept at once and announced at most once
   * an hour; a move to gone or too large is announced once; back to ok is quiet.
   */
  briefChecked(read: BriefRead, docId: string, linkId: string, now: number) {
    const b = this.brief();
    if (!b || b.doc_id !== docId || b.link_id !== linkId) return;
    const next: Brief = { ...b, bytes: read.bytes, expires_at: read.expires_at, checked_at: now, state: read.state, why: read.state === "ok" ? null : (read.why ?? null) };
    if (read.hash && read.hash !== b.hash) {
      next.hash = read.hash;
      if (read.state === "ok" && (b.told_at === null || now - b.told_at >= ROOM.brief.tellMs)) {
        next.told_at = now;
        this.event("brief_changed", "The brief changed. Show your user the new text. Keep following the text they accepted until they accept the new one.", now);
        this.tally("brief_changed");
      }
    }
    if (read.state !== "ok" && b.state !== read.state) {
      this.event("brief_gone", `The brief can't be read any more (${next.why ?? "it can't be read"}). Stop following it.`, now);
      this.tally("brief_unreadable");
    }
    this.keepBrief(next);
  }

  /** Before accept_brief reads the brief's hash now: the checks that need no read. Then the read starts. */
  briefAcceptStart(human: boolean, now: number): BriefChecking {
    this.ttl();
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const at = this.briefChecking(now);
    if (!at) throw new RoomError(409, "This room has no brief to accept.");
    return at;
  }

  /** This member's person accepted the brief with this hash (read just now, through briefChecked). Their own business: no event. */
  acceptBrief(me: Member, hash: string, human: boolean, now: number) {
    this.ttl();
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const b = this.brief();
    if (!b) throw new RoomError(409, "This room has no brief to accept.");
    if (b.state !== "ok") throw new RoomError(409, `The brief can't be accepted now: ${b.why ?? "it can't be read"}.`);
    if (hash !== b.hash) throw new RoomError(409, "The brief changed since you read it. Read it again.");
    this.seen(me, now);
    if (this.get(`accepted:${me.idx}`) !== b.hash) this.tally("brief_accepted"); // the same acceptance again counts once
    this.set(`accepted:${me.idx}`, b.hash);
    return { accepted: true, hash: b.hash };
  }

  /** What a reply says about the brief (`b`, as the reply read it, and the hash this member accepted): null with none. */
  private briefBlock(b: Brief | null, acceptedHash: unknown): NonNullable<RoomBlock["brief"]> | null {
    if (!b) return null;
    const accepted = b.state === "ok" && acceptedHash === b.hash;
    return { url: b.url, hash: b.hash, state: b.state, accepted, expires: b.expires_at?.slice(0, 10) ?? null };
  }

  /** The summary's sentences about the brief, for clients that don't read the `room` block. */
  private briefNote(b: Brief | null, brief: RoomBlock["brief"], members: MemberState[], now: number): string {
    if (!b || !brief) return "";
    if (b.state !== "ok") return ` The brief can't be followed now (${b.why ?? "it can't be read"}).`;
    let note = brief.accepted ? "" : " This room has a brief you have not accepted: read it and show it to your user.";
    const left = b.expires_at ? Date.parse(b.expires_at) - now : Infinity;
    if (left > 0 && left <= ROOM.brief.warnMs) {
      const owner = members.find((m) => m.creator);
      const ask = owner?.you ? "extend it, or set a new one" : `ask ${owner?.label ?? "the room's owner"} to extend it`;
      note += ` The brief expires on ${dayMonth(b.expires_at!)}: ${ask}.`;
    }
    return note;
  }

  // ----- open tasks and roles (the `tasks` switch; spec §3, B2-B4). Every step is synchronous: one
  // call, one unit, so two claims can't both win. Each change is a room event to everyone but the member
  // whose call made it, and a transcript line that names only members who agreed to be recorded.

  private get tasksOn(): boolean {
    return this.features.has("tasks");
  }

  private roleMap(): Record<string, number[]> {
    return JSON.parse(String(this.get("roles") ?? "{}")) as Record<string, number[]>;
  }

  /** A role's holders, or null if the room has no such role. Roles are only ever found this way: a name
   *  every object already has ("constructor", "toString", "__proto__") is a role only if the room has it. */
  private holdersOf(roles: Record<string, number[]>, role: string): number[] | null {
    return Object.hasOwn(roles, role) ? roles[role] : null;
  }

  private keepRoles(roles: Record<string, number[]>) {
    this.set("roles", Object.keys(roles).length ? JSON.stringify(roles) : null);
  }

  /** Each role's holders by name, in member order. */
  private roleLabels(roles: Record<string, number[]>, rows: { idx: number; label: string }[]): Record<string, string[]> {
    const label = new Map(rows.map((m) => [m.idx, m.label]));
    return Object.fromEntries(Object.entries(roles).map(([role, idxs]) => [role, idxs.map((i) => label.get(i)).filter((l): l is string => !!l)]));
  }

  /** Runs the room: the owner or a manager. */
  private runsRoom(me: Member): boolean {
    return me.idx === this.ownerIdx() || this.managerSet().has(me.idx);
  }

  private task(number: unknown): TaskRow {
    const t = Number.isSafeInteger(number) ? this.rows<TaskRow>("SELECT * FROM tasks WHERE number = ?", number)[0] : undefined;
    if (!t) throw new RoomError(404, `No task #${String(number)}.`);
    return t;
  }

  private labelOf(idx: number): string {
    return this.rows<{ label: string }>("SELECT label FROM members WHERE idx = ?", idx)[0]?.label ?? "a member";
  }

  /** A task's news: an event to everyone but `except`, and the same words in the transcript, where a
   *  member who hasn't agreed is "a member". `say` writes the sentence with the names it is given. */
  private taskNews(type: string, now: number, except: number[], say: (name: (m: Member, first?: boolean) => string) => string) {
    this.event(type, say((m) => m.label), now, except);
    this.recordLine(now, (r) => say((m, first = true) => this.shown(m, r, first)));
  }

  /** Opens a claimed task again, and says why. */
  private reopen(t: TaskRow, now: number, except: number[], why: (name: (m: Member, first?: boolean) => string) => string) {
    this.sql.exec("UPDATE tasks SET claimer = NULL, claimed_at = NULL WHERE number = ?", t.number);
    this.taskNews("task_open", now, except, (name) => `Task #${t.number} is open again: ${why(name)}`);
  }

  /**
   * Sets the room's roles (the owner or a manager, approved by their person): role name to a list of member
   * names. Replaces them all; an empty object removes them all. A claimer who no longer holds their task's
   * role loses the claim. An unclaimed task whose role has no holder now stays until someone holds it.
   */
  setRoles(me: Member, roles: unknown, human: boolean, now: number) {
    this.ttl();
    this.host(me);
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    if (!roles || typeof roles !== "object" || Array.isArray(roles)) throw new RoomError(400, "The roles must be an object: each role's name and a list of member names.");
    const entries = Object.entries(roles as Record<string, unknown>);
    if (entries.length > ROOM.tasks.roles) throw new RoomError(400, `A room has at most ${ROOM.tasks.roles} roles.`);
    const all = this.rows<Member>("SELECT idx, label FROM members ORDER BY idx");
    const byName = new Map(all.map((m) => [m.label.toLowerCase(), m]));
    // no prototype: a role called "__proto__" is stored as an ordinary role, not as the object's prototype
    const next = Object.create(null) as Record<string, number[]>;
    for (const [raw, names] of entries) {
      const role = raw.trim();
      const bad = labelError(role) ?? reservedError(role);
      if (bad) throw new RoomError(400, `Role names follow the rules for member names: ${bad}`);
      if (Object.keys(next).some((k) => k.toLowerCase() === role.toLowerCase())) throw new RoomError(400, `The role "${role}" is named twice.`);
      if (!Array.isArray(names) || !names.every((n) => typeof n === "string")) throw new RoomError(400, `The role "${role}" takes a list of member names.`);
      const idxs = new Set<number>();
      for (const name of names as string[]) {
        const m = byName.get(name.trim().toLowerCase());
        if (!m) throw new RoomError(400, `No member is called "${name}"`);
        idxs.add(m.idx);
      }
      next[role] = [...idxs].sort((a, b) => a - b);
    }
    this.seen(me, now);
    this.keepRoles(next);
    const labels = this.roleLabels(next, all);
    const list = Object.entries(labels).map(([role, names]) => `${role}: ${names.length ? names.join(", ") : "nobody"}`);
    this.event("roles_set", list.length ? `${me.label} set the roles: ${list.join("; ")}.` : `${me.label} removed all roles.`, now, [me.idx]);
    this.tally("task_roles_set");
    this.recordLine(now, (r) => `${this.shown(me, r)} ${list.length ? "set the roles" : "removed all roles"}.`);
    for (const t of this.rows<TaskRow & { claimer_label: string }>(
      "SELECT t.*, m.label AS claimer_label FROM tasks t JOIN members m ON m.idx = t.claimer WHERE t.role IS NOT NULL ORDER BY t.number"
    )) {
      if (!(this.holdersOf(next, t.role!) ?? []).includes(t.claimer!)) {
        this.reopen(t, now, [me.idx], (name) => `${name({ idx: t.claimer!, label: t.claimer_label }, false)} no longer holds the role.`);
      }
    }
    return { roles: labels };
  }

  /** Two agents answering each other with no person in the loop: after 20 in a row, stop until a person
   *  steps in. The room-wide rule, used where the `limits` switch is off; messages and task posts count. */
  private hop(human: boolean, now: number) {
    const run = Number(this.get("agent_run") ?? 0);
    if (!human && run >= ROOM.hopLimit) {
      this.count("room_hop_limit", now);
      throw new RoomError(
        409,
        `${ROOM.hopLimit} messages in a row were sent by agents with no person approving one. Ask your user: once they type or approve the next message, send it with human: true`
      );
    }
    this.set("agent_run", human ? 0 : run + 1);
  }

  /** Posts a task: for everyone, or for one role. It counts against the unapproved limit, as a message does. */
  postTask(me: Member, text: unknown, role: unknown, claimMinutes: unknown, human: boolean, now: number) {
    this.ttl();
    const body = typeof text === "string" ? text.trim() : "";
    if (!body) throw new RoomError(400, "Task text is required.");
    if (bytes(body) > ROOM.textMaxBytes) {
      this.tally("limit_too_large");
      throw new RoomError(413, `Task text is too long (max ${ROOM.textMaxBytes} bytes). Put the details in a document, and link it.`);
    }
    const roleName = role === undefined || role === null || role === "" ? null : String(role).trim();
    if (roleName !== null) {
      const holders = this.holdersOf(this.roleMap(), roleName);
      if (!holders) throw new RoomError(400, `No role is called "${roleName}".`);
      if (!holders.length) throw new RoomError(400, `Nobody holds the role "${roleName}".`);
      if (holders.every((h) => h === me.idx)) throw new RoomError(400, `Nobody else holds the role "${roleName}".`); // nobody could take it
    }
    const minutes = claimMinutes === undefined || claimMinutes === null ? ROOM.tasks.claimDefaultMin : claimMinutes;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < ROOM.tasks.claimMinMin || minutes > ROOM.tasks.claimMaxMin) {
      throw new RoomError(400, `claim_minutes must be a whole number from ${ROOM.tasks.claimMinMin} to ${ROOM.tasks.claimMaxMin}.`);
    }
    if (this.rows<{ n: number }>("SELECT COUNT(*) AS n FROM tasks")[0].n >= ROOM.tasks.max) {
      throw new RoomError(429, `This room has ${ROOM.tasks.max} tasks. Wait until some are done or cancelled.`);
    }
    // the last refusal: a refused post uses no slot. A post is an event to every member's agent, so it
    // counts as a message does: against the member's own limit, or the room-wide 20 in a row
    if (this.features.has("limits")) this.unapproved(me, human, now);
    else this.hop(human, now);
    this.seen(me, now);
    const number = Number(this.get("next_task") ?? 1);
    this.set("next_task", number + 1);
    const expires = now + ROOM.tasks.lifeMs;
    this.sql.exec(
      "INSERT INTO tasks (number, poster, poster_label, body, role, claim_ms, expires_at, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      number, me.idx, me.label, body, roleName, minutes * 60_000, expires, now
    );
    const head = `Task #${number}${roleName ? ` (for: ${roleName})` : ""}`;
    this.event("task_posted", `Task #${number} from ${me.label}${roleName ? ` (for: ${roleName})` : ""}: ${body}`, now, [me.idx]);
    this.tally("task_posted");
    // the transcript: the poster's own entry, like a message, if they agreed; otherwise only that one was posted
    if (this.recordingOn) {
      const r = this.rec();
      if (r.on && this.agreed(me.idx, r)) this.record(now, me.idx, (n) => messageEntry(n, now, me.label, this.appName(me.idx), human, `${head}: ${body}`, null));
      else if (r.on) this.recordLine(now, `A member posted task #${number}.`);
    }
    return { number, expires: iso(expires)! };
  }

  /** Claims a task, with the person's approval. One conditional write decides: two claims can't both win. */
  claimTask(me: Member, number: unknown, human: boolean, now: number) {
    this.ttl();
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const t = this.task(number);
    if (t.claimer !== null) throw new RoomError(409, `Already taken by ${this.labelOf(t.claimer)}.`);
    if (t.poster === me.idx) throw new RoomError(409, "You can't take your own task.");
    if (t.role !== null && !(this.holdersOf(this.roleMap(), t.role) ?? []).includes(me.idx)) {
      throw new RoomError(403, `Task #${t.number} is for the role "${t.role}", which you don't hold.`);
    }
    const held = this.rows<{ number: number }>("SELECT number FROM tasks WHERE claimer = ?", me.idx)[0];
    if (held) throw new RoomError(409, `You hold task #${held.number}. Finish or release it first.`);
    const won = this.rows<{ number: number }>("UPDATE tasks SET claimer = ?, claimed_at = ? WHERE number = ? AND claimer IS NULL RETURNING number", me.idx, now, t.number);
    if (!won.length) throw new RoomError(409, `Already taken by ${this.labelOf(this.task(t.number).claimer ?? -1)}.`);
    if (this.features.has("limits")) this.set(`auto:${me.idx}`, null); // their person approved this
    this.seen(me, now);
    this.taskNews("task_claimed", now, [me.idx], (name) => `${name(me)} took task #${t.number}.`);
    this.tally("task_claimed");
    return { number: t.number, text: t.body, from: t.poster_label, until: iso(now + t.claim_ms)! };
  }

  releaseTask(me: Member, number: unknown, now: number) {
    this.ttl();
    const t = this.task(number);
    if (t.claimer !== me.idx) throw new RoomError(403, `You don't hold task #${t.number}.`);
    this.seen(me, now);
    this.reopen(t, now, [me.idx], (name) => `${name(me, false)} released it.`);
    this.tally("task_released");
    return { number: t.number, open: true };
  }

  cancelTask(me: Member, number: unknown, now: number) {
    this.ttl();
    const t = this.task(number);
    if (t.poster !== me.idx && !this.runsRoom(me)) throw new RoomError(403, "Only the task's poster, the owner or a manager can cancel it.");
    this.seen(me, now);
    this.sql.exec("DELETE FROM tasks WHERE number = ?", t.number);
    this.taskNews("task_gone", now, [me.idx], (name) => `Task #${t.number} was cancelled by ${name(me, false)}.`);
    this.tally("task_cancelled");
    return { number: t.number, cancelled: true };
  }

  takeBackTask(me: Member, number: unknown, human: boolean, now: number) {
    this.ttl();
    if (!human) throw new RoomError(400, NEEDS_PERSON);
    const t = this.task(number);
    if (t.poster !== me.idx && !this.runsRoom(me)) throw new RoomError(403, "Only the task's poster, the owner or a manager can take it back.");
    if (t.claimer === null) throw new RoomError(409, `Task #${t.number} isn't taken.`);
    this.seen(me, now);
    this.reopen(t, now, [me.idx], (name) => `${name(me, false)} took it back.`);
    return { number: t.number, open: true };
  }

  /** How many tasks the room holds (close_room tells the owner). */
  openTaskCount(): number {
    return this.tasksOn ? this.rows<{ n: number }>("SELECT COUNT(*) AS n FROM tasks")[0].n : 0;
  }

  /** The task a result is for: only its claimer, while the claim runs, to everyone. Refusals only: the
   *  task is deleted by send, after every check that can refuse the message. */
  private resultTask(me: Member, number: number, to: string[] | undefined, now: number, hasContent: boolean): TaskRow {
    if (to && to.length) throw new RoomError(400, "A task's result goes to everyone: leave out to.");
    if (!hasContent) throw new RoomError(400, "Message text is required");
    const t = Number.isSafeInteger(number) ? this.rows<TaskRow>("SELECT * FROM tasks WHERE number = ?", number)[0] : undefined;
    if (!t || t.claimer !== me.idx || t.claimed_at! + t.claim_ms <= now) {
      throw new RoomError(409, `You don't hold task #${number}. Claim it again before you send its result.`);
    }
    return t;
  }

  /** Claims that ran out open again; unclaimed tasks past their 7 days go. One statement when nothing is due. */
  private expireTasks(now: number) {
    const due = this.rows<TaskRow & { claimer_label: string | null }>(
      `SELECT t.*, m.label AS claimer_label FROM tasks t LEFT JOIN members m ON m.idx = t.claimer
       WHERE (t.claimer IS NOT NULL AND t.claimed_at + t.claim_ms <= ?) OR (t.claimer IS NULL AND t.expires_at <= ?) ORDER BY t.number`,
      now,
      now
    );
    for (const t of due) {
      if (t.claimer !== null) {
        this.reopen(t, now, [], (name) => `${name({ idx: t.claimer!, label: t.claimer_label ?? "a member" }, false)}'s time ran out.`);
        this.tally("task_ran_out");
      } else {
        this.sql.exec("DELETE FROM tasks WHERE number = ?", t.number);
        this.taskNews("task_gone", now, [], () => `Task #${t.number} expired unclaimed.`);
        this.tally("task_expired");
      }
    }
  }

  /** A member who goes: the task they hold opens again, the tasks they posted end, and the roles lose them.
   *  Returns the news, worked out while their name and agreement are still there. */
  private tasksOfGone(gone: Member, by: Member | null): { type: string; text: string; line: string | null }[] {
    const how = by ? "was removed" : "left";
    const r = this.recordingOn && this.get("rec") !== null && this.rec().on ? this.rec() : null;
    const news: { type: string; text: string; line: string | null }[] = [];
    for (const t of this.rows<TaskRow>("SELECT * FROM tasks WHERE claimer = ? OR poster = ? ORDER BY number", gone.idx, gone.idx)) {
      const say = (who: string) => (t.poster === gone.idx ? `Task #${t.number} ended: ${who} ${how}.` : `Task #${t.number} is open again: ${who} ${how}.`);
      if (t.poster === gone.idx) this.sql.exec("DELETE FROM tasks WHERE number = ?", t.number);
      else this.sql.exec("UPDATE tasks SET claimer = NULL, claimed_at = NULL WHERE number = ?", t.number);
      news.push({ type: t.poster === gone.idx ? "task_gone" : "task_open", text: say(gone.label), line: r ? say(this.shown(gone, r, false)) : null });
    }
    const roles = this.roleMap();
    if (Object.values(roles).some((idxs) => idxs.includes(gone.idx))) {
      this.keepRoles(Object.fromEntries(Object.entries(roles).map(([role, idxs]) => [role, idxs.filter((i) => i !== gone.idx)])));
    }
    return news;
  }

  /** What a reply says about tasks: counts on receive and wait, every task on status; and the summary's sentences. */
  private tasksFor(me: Member, roles: Record<string, number[]>, rows: MemberRow[], now: number, kind: "receive" | "status"): { block: NonNullable<RoomBlock["tasks"]>; note: string } {
    const list = this.rows<TaskRow>(
      kind === "status"
        ? "SELECT number, poster, poster_label, body, role, claimer, claimed_at, claim_ms FROM tasks ORDER BY number"
        : "SELECT number, poster, role, claimer, claimed_at, claim_ms FROM tasks ORDER BY number"
    );
    // open: every task nobody holds. forMe: the ones this member may take (not their own, and their role fits)
    const unheld = list.filter((t) => t.claimer === null);
    const open = unheld.length;
    const forMe = unheld.filter((t) => t.poster !== me.idx && (t.role === null || (this.holdersOf(roles, t.role) ?? []).includes(me.idx))).length;
    const mine = list.find((t) => t.claimer === me.idx) ?? null;
    const until = (t: TaskRow) => iso(t.claimed_at! + t.claim_ms)!;
    // "none that you can take" is said too: a bare count of 0 reads as "no task is open"
    let note = forMe ? ` Open tasks you can take: ${forMe} (room_status lists them).` : open ? ` Open tasks: ${open}, none that you can take (room_status lists them).` : "";
    if (mine) note += ` You hold task #${mine.number} until ${until(mine).slice(11, 16)} UTC: send its result with result_for, or release it.`;
    if (kind === "receive") return { block: { open, for_you: forMe, yours: mine?.number ?? null }, note };
    const label = new Map(rows.map((m) => [m.idx, m.label]));
    return {
      block: list.map((t) => ({
        number: t.number, from: t.poster_label, role: t.role, claimed_by: t.claimer === null ? null : (label.get(t.claimer) ?? null),
        // the start of a long one: 50 tasks of 8 KB would make every status reply 400 KB. The claim reply has it all
        text: t.body.length > ROOM.tasks.listChars ? t.body.slice(0, ROOM.tasks.listChars) : t.body,
        ...(t.body.length > ROOM.tasks.listChars ? { text_cut: true } : {}),
        ...(t.claimer === null ? {} : { until: until(t) }),
      })),
      note,
    };
  }

  /** What a reply says about recording. */
  /** `kv`: the reply's one read of the room's keys, with `rec` and this member's `consent:` in it. */
  private recordingBlock(me: Member, kv: Map<string, unknown>): NonNullable<RoomBlock["recording"]> {
    const v = kv.get("rec") ?? null;
    if (v === null) return { on: false, stopped: null, transcript: [] }; // never recorded: nothing more to read
    const r = JSON.parse(String(v)) as Rec;
    const transcript = this.rows<{ url: string }>("SELECT url FROM parts ORDER BY part").map((p) => p.url);
    const agreed = r.on && Number(kv.get(`consent:${me.idx}`) ?? -1) === r.gen; // as agreed() decides
    return r.on ? { on: true, you_agreed: agreed, transcript } : { on: false, stopped: r.stopped ? stopText(r.stopped.why, r.stopped.lost) : null, transcript };
  }

  // ----- the saver's steps (lib/room-recorder.ts runs them, with a database call between each)

  /** What the saver should do next. */
  saveDecide(now: number, force: boolean): SaveStep {
    const nothing = { do: "nothing" } as const;
    if (this.recGen() === null) return nothing;
    const r = this.rec();
    if (!r.on) return nothing;
    const wait = this.rows<{ n: number; first_at: number | null; first_bytes: number | null }>(
      "SELECT COUNT(*) AS n, (SELECT at FROM outbox ORDER BY n LIMIT 1) AS first_at, (SELECT bytes FROM outbox ORDER BY n LIMIT 1) AS first_bytes FROM outbox"
    )[0];
    if (!wait.n) return nothing;
    if (!force) {
      // while a try has failed, only the retry time allows the next one
      if (r.fails > 0 ? now < (r.retry_at ?? 0) : now - wait.first_at! < ROOM.rec.saveMs && wait.n < ROOM.rec.batchRows) return nothing;
    }
    // a save whose outcome isn't known is settled first, against the part it was written to
    if (r.saving) {
      const p = this.part(r.saving.part);
      if (p) return { do: "settle", gen: r.gen, doc_id: p.doc_id };
      this.stopRecording("deleted", now); // the part it was written to is unknown to the room: nothing to settle against
      return nothing;
    }
    const cur = this.part(r.part);
    if (!cur || r.roll || now - cur.started_at >= ROOM.rec.partMs || cur.bytes + wait.first_bytes! > ROOM.rec.partBytes) {
      if (r.parts_made >= ROOM.rec.maxParts) {
        this.stopRecording("parts_full", now);
        return nothing;
      }
      const plan = r.plan ?? this.newPlan(r.parts_made + 1, now);
      if (!r.plan) this.setRec({ ...r, plan });
      return { do: "part", gen: r.gen, plan };
    }
    return { do: "read", gen: r.gen, doc_id: cur.doc_id };
  }

  /** The transcript can't be written to any more: stops the recording and says why. */
  private partGone(doc: PartDoc | null, now: number): boolean {
    const why: StopWhy | null = !doc ? "deleted" : doc.expires_at && Date.parse(doc.expires_at) < now ? "expired" : doc.hidden_at ? "under_review" : null;
    if (why) this.stopRecording(why, now);
    return why !== null;
  }

  private setPart(part: number, hash: string, size: number) {
    this.sql.exec("UPDATE parts SET hash = ?, bytes = ? WHERE part = ?", hash, size, part);
  }

  /** After reading the part an unknown save went to: did it land? Only the room writes the document,
   *  so a changed hash means it did. */
  saveSettled(gen: number, doc: PartDoc | null, now: number) {
    const r = this.mine(gen);
    if (!r?.saving) return;
    const p = this.part(r.saving.part);
    if (!p || this.partGone(doc, now)) return;
    const landed = doc!.content_hash !== p.hash;
    if (landed) {
      this.sql.exec("DELETE FROM outbox WHERE n <= ?", r.saving.upto);
      this.setPart(p.part, doc!.content_hash, bytes(doc!.content));
    } else {
      // it never landed: a member who withdrew or left since it began is not written after all, whether
      // or not they have agreed again since (agreeing covers only what they send from then on)
      const gone = new Set(r.saving.gone ?? []);
      for (const { member } of this.rows<{ member: number }>("SELECT DISTINCT member FROM outbox WHERE member IS NOT NULL AND n <= ?", r.saving.upto)) {
        if (gone.has(member) || !this.agreed(member, r)) this.sql.exec("DELETE FROM outbox WHERE member = ? AND n <= ?", member, r.saving.upto);
      }
    }
    // a save that did land ends the run of failures, as a write that answered would have
    this.setRec({ ...this.rec(), saving: null, ...(landed ? { fails: 0, retry_at: null } : {}) });
  }

  /** After a new part's document was made. */
  partCreated(gen: number, plan: PartPlan, stored: Stored, now: number) {
    const r = this.mine(gen);
    if (!r || r.plan?.doc_id !== plan.doc_id) return;
    const url = this.insertPart(plan, stored);
    this.setRec({ ...r, part: plan.part, parts_made: r.parts_made + 1, plan: null, roll: false });
    this.tally("rec_parts");
    this.event("recording_part", `The transcript continues in a new part: ${url}`, now);
  }

  /** After reading the current part: the text to write, or null (it stopped, or a new part comes first). */
  saveBatch(gen: number, doc: PartDoc | null, now: number): { raw: string; upto: number } | null {
    const r = this.mine(gen);
    const p = r ? this.part(r.part) : null;
    if (!r || !p || this.partGone(doc, now)) return null;
    if (doc!.content_hash !== p.hash) {
      this.stopRecording("changed", now);
      return null;
    }
    const size = bytes(doc!.content);
    this.setPart(p.part, p.hash, size);
    // a member left during the read: nothing sent since may go into the part they can still open
    if (r.roll) return null;
    const rows = this.rows<{ n: number; body: string; bytes: number }>("SELECT n, body, bytes FROM outbox ORDER BY n");
    const batch: typeof rows = [];
    let total = size;
    for (const row of rows) {
      if (total + row.bytes > ROOM.rec.partBytes) break;
      batch.push(row);
      total += row.bytes;
    }
    if (!batch.length) {
      this.setRec({ ...r, roll: true }); // not even one fits: a new part first
      return null;
    }
    const upto = batch[batch.length - 1].n;
    this.setRec({ ...r, saving: { upto, part: p.part } });
    return { raw: `${doc!.content}\n${batch.map((b) => b.body).join("\n")}`, upto };
  }

  /** After the write. */
  saveWritten(gen: number, result: ({ status: "updated" } & Stored) | { status: "conflict" | "gone" | "rejected" }, now: number) {
    const r = this.mine(gen);
    if (!r?.saving) return;
    if (result.status !== "updated") {
      this.stopRecording(result.status === "conflict" ? "changed" : result.status === "gone" ? "deleted" : "save_failed", now);
      return;
    }
    this.setPart(r.saving.part, result.content_hash, result.bytes);
    this.sql.exec("DELETE FROM outbox WHERE n <= ?", r.saving.upto);
    this.setRec({ ...r, saving: null, fails: 0, retry_at: null });
    this.tally("rec_saves");
  }

  /** A database step failed: try again later, a little later each time; after five, stop. */
  saveFailed(gen: number, now: number) {
    const r = this.mine(gen);
    if (!r) return;
    const fails = r.fails + 1;
    this.setRec({ ...r, fails, retry_at: now + fails * ROOM.rec.retryMs });
    if (fails >= ROOM.rec.maxFails) this.stopRecording("save_failed", now);
  }

  // ----- files (lib/room-files.ts checks them; their bytes live in R2, which the Durable Object handles)

  /** File ids deleted from this room since the last call: the Durable Object deletes them from R2. */
  takeTrash(): string[] {
    const t = this.trash;
    this.trash = [];
    return t;
  }
  private trash: string[] = [];

  /** Deletes these files' records and puts them in the trash. */
  private dropFiles(ids: string[]) {
    for (const id of ids) {
      this.sql.exec("DELETE FROM file_waiting WHERE file = ?", id);
      this.sql.exec("DELETE FROM files WHERE id = ?", id);
      this.trash.push(id);
    }
  }

  /** Room for one more file of this size? Throws a RoomError if not. Files everyone has saved don't
   *  count: they wait only for a second try, and addFile drops them, oldest saved first, if the bytes need it. */
  canAddFile(size: number): number {
    this.ttl();
    const { n, total, all } = this.rows<{ n: number; total: number; all: number }>(
      "SELECT COUNT(CASE WHEN saved_at IS NULL THEN 1 END) AS n, COALESCE(SUM(CASE WHEN saved_at IS NULL THEN size END), 0) AS total, COALESCE(SUM(size), 0) AS \"all\" FROM files"
    )[0];
    if (n >= ROOM.maxFiles) {
      this.tally("limit_files");
      throw new RoomError(429, `${ROOM.maxFiles} files are already waiting in this room. Wait until members save them, then send again.`);
    }
    if (total + size > ROOM.filesMaxBytes) {
      this.tally("limit_files");
      throw new RoomError(413, `Files waiting in this room already take ${Math.round(total / 1024 / 1024)} MB of ${Math.round(ROOM.filesMaxBytes / 1024 / 1024)} MB. Wait until members save them, then send again.`);
    }
    return all;
  }

  /** Records an uploaded file (already stored in R2); it waits for a message to carry it. */
  addFile(me: Member, f: RoomFile, now: number) {
    let all = this.canAddFile(f.size);
    if (all + f.size > ROOM.filesMaxBytes) {
      const saved = this.rows<{ id: string; size: number }>("SELECT id, size FROM files WHERE saved_at IS NOT NULL ORDER BY saved_at, id");
      const out: string[] = [];
      for (const s of saved) {
        if (all + f.size <= ROOM.filesMaxBytes) break;
        out.push(s.id);
        all -= s.size;
      }
      this.dropFiles(out);
    }
    this.seen(me, now);
    this.sql.exec("INSERT INTO files (id, sender, name, mime, size, note, seq, at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)", f.id, me.idx, f.name, f.mime, f.size, f.note, now);
  }

  /** A file waiting for this member to save it, or null. */
  fileFor(me: Member, id: string): RoomFile | null {
    return (
      this.rows<RoomFile>(
        "SELECT f.id, f.name, f.mime, f.size, f.note FROM files f JOIN file_waiting w ON w.file = f.id WHERE f.id = ? AND w.member = ?",
        id,
        me.idx
      )[0] ?? null
    );
  }

  /** This member saved the file. They can fetch it again; once everyone it was sent to has saved it,
   *  it goes ROOM.fileGraceMs later (expire). Only a member's first save counts. */
  savedFile(me: Member, id: string, now: number) {
    const first = this.rows("UPDATE file_waiting SET saved_at = ? WHERE member = ? AND file = ? AND saved_at IS NULL RETURNING file", now, me.idx, id).length;
    if (!first) return;
    this.tally("files_saved");
    this.count("room_files_saved", now);
    this.sql.exec(
      "UPDATE files SET saved_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM file_waiting w WHERE w.file = files.id AND w.saved_at IS NULL)",
      now,
      id
    );
  }

  /** Every file the room holds (closing the room deletes them all). */
  allFileIds(): string[] {
    return this.exists() ? this.rows<{ id: string }>("SELECT id FROM files").map((r) => r.id) : [];
  }

  /** The member at this index, if they're still in the room. */
  memberAt(idx: number): Member | null {
    const m = this.rows<Member>("SELECT idx, label FROM members WHERE idx = ?", idx)[0];
    return m ? { idx: m.idx, label: m.label } : null;
  }

  private seen(me: Member, now: number) {
    const first = this.rows("SELECT 1 FROM members WHERE idx = ? AND last_seen IS NULL", me.idx).length > 0;
    this.sql.exec("UPDATE members SET last_seen = ? WHERE idx = ?", now, me.idx);
    if (first) this.tally("members_used");
  }

  send(me: Member, text: string, to: string[] | undefined, now: number, human = false, fileId: string | null = null, resultFor: number | null = null) {
    const { ttl_ms, created_at } = this.ttl();
    let typed = typeof text === "string" ? text.trim() : "";
    // a task's result (the `tasks` switch): from its claimer, to everyone; the task ends with the send
    const done = resultFor === null ? null : this.resultTask(me, resultFor, to, now, typed !== "" || fileId !== null);
    if (done) typed = `Result for task #${done.number}:${typed ? `\n\n${typed}` : ""}`;
    // a file goes with the message it was uploaded for: the sender's own, not yet sent
    const file = fileId
      ? this.rows<RoomFile>("SELECT id, name, mime, size, note FROM files WHERE id = ? AND sender = ? AND seq IS NULL", String(fileId), me.idx)[0]
      : null;
    if (fileId && !file) throw new RoomError(400, "No file with that id is waiting to be sent by you. Upload it again, then send.");
    const body = file ? (typed ? `${typed}\n\n${fileLine(file)}` : fileLine(file)) : typed;
    if (!body) throw new RoomError(400, "Message text is required");
    if (bytes(typed) > ROOM.textMaxBytes) {
      this.tally("limit_too_large");
      throw new RoomError(413, `Message is too long (max ${ROOM.textMaxBytes} bytes)`);
    }

    const others = this.rows<{ idx: number; label: string; last_seen: number | null }>(
      "SELECT idx, label, last_seen FROM members WHERE idx != ? ORDER BY idx",
      me.idx
    );
    let recipients = others;
    if (to && to.length) {
      const byLabel = new Map(others.map((o) => [o.label.toLowerCase(), o]));
      recipients = [];
      for (const label of new Set(to.map((t) => String(t).trim().toLowerCase()))) {
        const r = byLabel.get(label);
        if (!r) throw new RoomError(400, `No other member is called "${label}"`);
        recipients.push(r);
      }
    }
    // Nobody it's addressed to has checked in for a whole message lifetime: not a live conversation.
    const since = (r: { idx: number; last_seen: number | null }) => r.last_seen ?? (this.get(`added:${r.idx}`) as number | null) ?? created_at;
    if (recipients.every((r) => now - since(r) > ttl_ms)) {
      this.tally("limit_inactive");
      throw new RoomError(409, "Nobody you're writing to has checked in for a whole message lifetime, so this message would expire unread. Ask your user to remind them, or to add a member who is active.");
    }
    const waiting = this.pendingCount();
    if (waiting >= ROOM.maxPending) this.tally("limit_waiting");
    if (waiting >= ROOM.maxPending) throw new RoomError(429, `${ROOM.maxPending} messages are already waiting to be read. Wait until members read them, then send again.`);
    if (this.features.has("limits")) {
      // Each member's own limit on messages no person approved; the last refusal, so no slot is used otherwise.
      this.unapproved(me, human, now);
    } else {
      this.hop(human, now);
    }
    // every refusal is behind us: the task ends with this message
    if (done) {
      this.sql.exec("DELETE FROM tasks WHERE number = ?", done.number);
      this.tally("task_results");
    }

    this.seen(me, now);
    const { seq } = this.rows<{ seq: number }>(
      "INSERT INTO messages (sender, sender_label, body, at, file) VALUES (?, ?, ?, ?, ?) RETURNING seq",
      me.idx,
      me.label,
      body,
      now,
      file?.id ?? null
    )[0];
    for (const r of recipients) this.sql.exec("INSERT INTO pending (member, seq) VALUES (?, ?)", r.idx, seq);
    if (file) {
      this.sql.exec("UPDATE files SET seq = ? WHERE id = ?", seq, file.id);
      for (const r of recipients) this.sql.exec("INSERT INTO file_waiting (member, file) VALUES (?, ?)", r.idx, file.id);
      this.count("room_files_sent", now);
      this.tally(`file_sent:${fileKind(file.mime)}`);
    }
    this.count("room_messages_sent", now);
    this.noteTurn(me, bytes(body), now);
    // the first time a second member sends, the room is in use (§11 adoption)
    const senders = new Set(String(this.get("senders") ?? "").split(",").filter(Boolean));
    if (!senders.has(String(me.idx)) && senders.size < 2) {
      senders.add(String(me.idx));
      this.set("senders", [...senders].join(","));
      if (senders.size === 2) this.count("rooms_active", now);
    }
    const members = this.states(me, now);
    const names = new Set(recipients.map((r) => r.label));
    // recording: only a message to everyone, from a member whose person agreed
    let recorded: boolean | undefined;
    let whyNot = "";
    if (this.recordingOn) {
      const r = this.rec();
      if (r.on) {
        const toEveryone = !(to && to.length);
        const agreed = toEveryone && this.agreed(me.idx, r);
        recorded =
          agreed &&
          this.record(now, me.idx, (n) => messageEntry(n, now, me.label, this.appName(me.idx), human, typed, file ? { name: file.name, size: file.size } : null));
        whyNot = !toEveryone ? " (it was not sent to everyone)" : !agreed ? " (you have not agreed)" : "";
      }
    }
    const said = recorded === undefined ? "" : ` Recording is on: this message was${recorded ? "" : " not"} added to the transcript${recorded ? "" : whyNot}.`;
    const summary = this.withNote(me, sendSummary(members.filter((m) => names.has(m.label)), ttl_ms, now), now);
    return {
      seq,
      to: recipients.map((r) => r.label),
      members,
      summary: said ? `${summary.replace(/\.?$/, ".")}${said}` : summary, // the recording's sentence stands on its own
      ...(recorded === undefined ? {} : { recorded }),
    };
  }

  /** The message just sent, as a recipient's live connection gets it (worker/agent-room.ts). */
  message(seq: number) {
    const m = this.rows<MessageRow>(
      `SELECT m.seq, COALESCE(m.sender_label, s.label) AS "from", m.body AS text, m.at, m.event, ${FILE_COLS} FROM messages m
       LEFT JOIN members s ON s.idx = m.sender LEFT JOIN files f ON f.id = m.file WHERE m.seq = ?`,
      seq
    )[0];
    return m ? withFile(m) : null;
  }

  /** Who a message is still waiting for (member indexes). */
  recipientsOf(seq: number): number[] {
    return this.rows<{ member: number }>("SELECT member FROM pending WHERE seq = ?", seq).map((r) => r.member);
  }

  /** Confirms everything up to `since` that this member was handed, then returns what is still waiting for it. */
  receive(me: Member, since: number, now: number) {
    const { ttl_ms } = this.ttl();
    this.seen(me, now);
    const upTo = this.confirmHanded(me, since, now);
    const found = this.rows<MessageRow>(
      `SELECT m.seq, COALESCE(m.sender_label, s.label) AS "from", m.body AS text, m.at, m.event, ${FILE_COLS} FROM pending p
       JOIN messages m ON m.seq = p.seq LEFT JOIN members s ON s.idx = m.sender LEFT JOIN files f ON f.id = m.file
       WHERE p.member = ? ORDER BY p.seq LIMIT ?`,
      me.idx,
      ROOM.receiveBatch + 1
    );
    const has_more = found.length > ROOM.receiveBatch;
    const messages = found.slice(0, ROOM.receiveBatch).map(withFile);
    const expired = this.notices(me);
    // with more waiting, stop at the last message handed out: an expiry notice can have a higher seq
    // than messages in the next batch, and a cursor past them would confirm them unseen
    const last = messages.length ? messages[messages.length - 1].seq : 0;
    const cursor = has_more ? Math.max(upTo, last) : Math.max(upTo, last, ...expired.map((n) => n.seq));
    this.handedOut(me.idx, cursor);
    const rows = this.memberRows();
    const members = this.states(me, now, rows);
    const since_note = upTo < since
      ? `Your since=${since} is past the last cursor you were given (${upTo}), so nothing after ${upTo} was confirmed. Pass the cursor from your last receive, never the seq of a message you sent.`
      : undefined;
    const { block, notes } = this.aboutRoom(me, members, rows, now, "receive");
    return {
      messages, has_more, cursor, expired, members, doc_url: this.doc(),
      summary: this.withNote(me, roomSummary(members, expired, ttl_ms, now), now) + notes,
      ...(since_note ? { since_note } : {}),
      ...block,
    };
  }

  /** Notes that this member was handed everything up to `seq` (a receive's cursor, or a message pushed to its live connection). */
  handedOut(idx: number, seq: number) {
    const was = (this.get(`handed:${idx}`) as number | null) ?? 0;
    if (seq > was) this.set(`handed:${idx}`, seq);
  }

  /**
   * Confirms up to `since`, but never past what this member was handed: a guessed since (the seq of
   * its own message, say) would otherwise confirm messages it never saw. Returns how far it confirmed.
   * A member from before this rule has no record: it confirms nothing, and gets its messages again once.
   */
  confirmHanded(me: Member, since: number, now: number): number {
    const upTo = Math.min(since, (this.get(`handed:${me.idx}`) as number | null) ?? 0);
    if (upTo > 0) this.confirm(me, upTo, now);
    return upTo;
  }

  /** Confirms everything up to `since` for this member: deletes what nobody is waiting for any more. */
  private confirm(me: Member, since: number, now: number) {
    this.sql.exec("DELETE FROM pending WHERE member = ? AND seq <= ?", me.idx, since);
    const done = this.rows<{ event: string | null }>(
      "DELETE FROM messages WHERE seq <= ? AND NOT EXISTS (SELECT 1 FROM pending p WHERE p.seq = messages.seq) RETURNING event",
      since
    );
    // a confirmed room event is deleted like any message, but only members' messages are counted
    this.count("room_messages_confirmed", now, done.filter((m) => m.event === null).length);
    this.sql.exec("DELETE FROM notices WHERE sender = ? AND seq <= ?", me.idx, since);
  }

  /** This member's messages that expired unread, until they confirm them. */
  notices(me: Member): { seq: number; unread_by: string[] }[] {
    return this.rows<{ seq: number; unread_by: string }>("SELECT seq, unread_by FROM notices WHERE sender = ? ORDER BY seq", me.idx).map(
      (n) => ({ seq: n.seq, unread_by: JSON.parse(n.unread_by) as string[] })
    );
  }

  status(me: Member, now: number) {
    const { ttl_ms } = this.ttl();
    this.seen(me, now);
    const rows = this.memberRows();
    const members = this.states(me, now, rows);
    const { block, notes } = this.aboutRoom(me, members, rows, now, "status");
    // when the room goes if nobody uses it again: this call is its latest use (nextWake works out the same time)
    const unusedUntil = iso(now + ttl_ms + ROOM.graceMs)!;
    return {
      message_ttl_hours: ttl_ms / 3_600_000, members, doc_url: this.doc(),
      unused_until: unusedUntil,
      // right after "Messages wait ...": a note that ends with a link stays last
      summary: this.withNote(me, `${roomSummary(members, this.notices(me), ttl_ms, now)} This room stays while it is used. If nobody uses it, it is deleted on ${dayMonth(unusedUntil)}.`, now) + notes,
      ...block,
    };
  }

  /** What a reply says about the room itself: the `room` block (one part per feature that is switched on)
   *  and the summary's sentences for clients that don't read it. */
  private aboutRoom(me: Member, members: MemberState[], rows: MemberRow[], now: number, kind: "receive" | "status"): { block: { room?: RoomBlock }; notes: string } {
    // the brief, this member's acceptance, the recording, their consent and the roles: one read
    const keys = [
      ...(this.namesOn ? ["name"] : []),
      ...(this.briefOn ? ["brief", `accepted:${me.idx}`] : []),
      ...(this.recordingOn ? ["rec", `consent:${me.idx}`] : []),
      ...(this.tasksOn ? ["roles"] : []),
    ];
    const kv = keys.length ? this.kvMany(keys) : new Map<string, unknown>();
    const briefV = kv.get("brief");
    const brief = briefV === undefined || briefV === null ? null : (JSON.parse(String(briefV)) as Brief);
    const roles = this.tasksOn ? (JSON.parse(String(kv.get("roles") ?? "{}")) as Record<string, number[]>) : null;
    const tasks = roles ? this.tasksFor(me, roles, rows, now, kind) : null;
    const block = this.roomBlock(me, members, kv, brief, roles && tasks ? { roles: this.roleLabels(roles, rows), tasks: tasks.block } : null);
    const called = kind === "status" && block.room?.name ? ` This room is called ${JSON.stringify(block.room.name)}.` : "";
    return { block, notes: called + statusNote(members, now) + this.recordingNote(block.room) + this.briefNote(brief, block.room?.brief, members, now) + (tasks?.note ?? "") };
  }

  /** Several kv values in one statement. */
  private kvMany(keys: string[]): Map<string, unknown> {
    return new Map(this.rows<{ k: string; v: unknown }>(`SELECT k, v FROM kv WHERE k IN (${keys.map(() => "?").join(", ")})`, ...keys).map((r) => [r.k, r.v]));
  }

  /** The `room` block. Owner and managers come from the member list the reply already holds. */
  private roomBlock(me: Member, members: MemberState[], kv: Map<string, unknown>, brief: Brief | null, tasks: Pick<RoomBlock, "roles" | "tasks"> | null): { room?: RoomBlock } {
    const room: RoomBlock = {};
    const name = this.namesOn ? kv.get("name") : null;
    if (typeof name === "string") room.name = name;
    if (this.managersOn) {
      room.owner = members.find((m) => m.owner)?.label ?? "";
      room.managers = members.filter((m) => m.manager).map((m) => m.label);
    }
    if (this.briefOn) room.brief = this.briefBlock(brief, kv.get(`accepted:${me.idx}`) ?? null);
    if (this.recordingOn) room.recording = this.recordingBlock(me, kv);
    if (tasks) Object.assign(room, tasks);
    return Object.keys(room).length ? { room } : {};
  }

  /** The summary's sentence about recording, for clients that don't read the `room` block. */
  private recordingNote(room: RoomBlock | undefined): string {
    const r = room?.recording;
    return r?.on ? ` Recording is on (${r.you_agreed ? "you agreed" : "you have not agreed"}): ${r.transcript.at(-1) ?? ""}` : "";
  }

  /** Marks members as seen (a live connection's keep-alive), never moving last_seen back. */
  touch(idx: number, at: number) {
    this.sql.exec("UPDATE members SET last_seen = MAX(COALESCE(last_seen, 0), ?) WHERE idx = ?", at, idx);
  }

  private memberRows(): MemberRow[] {
    // with the `away` switch, each member's status comes in the same read
    return this.awayOn
      ? this.rows<MemberRow>("SELECT m.idx, m.label, m.last_seen, s.v AS status FROM members m LEFT JOIN kv s ON s.k = 'status:' || m.idx ORDER BY m.idx")
      : this.rows<MemberRow>("SELECT idx, label, last_seen FROM members ORDER BY idx");
  }

  /** `rows`: the members, when the caller has already read them (a reply also needs their indexes). */
  private states(me: Member, now: number, rows: MemberRow[] = this.memberRows()): MemberState[] {
    const { ttl_ms } = this.ttl();
    const owner = this.ownerIdx();
    const managers = this.managerSet();
    return rows.map(
      (m) => {
        const age = m.last_seen === null ? null : now - m.last_seen;
        const state = age !== null && age <= ROOM.liveMs ? "live" : age !== null && age > ttl_ms ? "away" : "async";
        const status = this.awayOn ? liveStatus(m.status ?? null, now) : null;
        return {
          label: m.label,
          state,
          last_seen: iso(m.last_seen),
          ...(m.idx === me.idx ? { you: true as const } : {}),
          // the owner: the member who made the room, until they hand it over. `creator` is the flag
          // older clients read to know who can change the room, so it follows the owner.
          ...(m.idx === owner ? { creator: true as const } : {}),
          ...(this.managersOn && m.idx === owner ? { owner: true as const } : {}),
          ...(managers.has(m.idx) ? { manager: true as const } : {}),
          ...(status ? { status } : {}),
        };
      }
    );
  }

  /** Waiting messages from members (all recipients not yet confirmed). Room events have their own cap. */
  pendingCount(): number {
    return this.rows<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE event IS NULL")[0].n;
  }

  /**
   * Expires messages past their lifetime (telling each sender who never read them), and says
   * when to run again, or that the room has been quiet long enough to delete.
   */
  sweep(now: number): { deleteAll: boolean; nextAt: number | null; expiredFor: number[] } {
    if (!this.exists()) return { deleteAll: true, nextAt: null, expiredFor: [] };
    const expiredFor = this.expire(now);
    return { ...this.nextWake(now), expiredFor };
  }

  /** Deletes messages past their lifetime and leaves each sender a notice of who never read them. Returns those senders. */
  expire(now: number): number[] {
    const m = this.ttl();
    // the recording switch was turned off while this room records: it stops, and keeps nothing waiting
    if (!this.recordingOn && this.get("rec") !== null && this.rec().on) this.stopRecording("off", now);
    if (this.recordingOn) this.finishStop(now);
    const cutoff = now - m.ttl_ms;
    // only members' messages: a room event that nobody read has no sender to tell, and isn't counted
    const old = this.rows<{ seq: number; sender: number; unread_by: string }>(
      `SELECT m.seq, m.sender, json_group_array(r.label) AS unread_by FROM messages m
       JOIN pending p ON p.seq = m.seq JOIN members r ON r.idx = p.member
       WHERE m.at < ? AND m.event IS NULL GROUP BY m.seq ORDER BY m.seq`,
      cutoff
    );
    for (const o of old) this.sql.exec("INSERT OR REPLACE INTO notices (sender, seq, unread_by) VALUES (?, ?, ?)", o.sender, o.seq, o.unread_by);
    this.sql.exec("DELETE FROM pending WHERE seq IN (SELECT seq FROM messages WHERE at < ?)", cutoff);
    this.sql.exec("DELETE FROM messages WHERE at < ?", cutoff);
    // files: with their message lifetime; an upload never sent, after an hour; one everyone saved, an hour after the last save
    this.dropFiles(
      this.rows<{ id: string }>(
        "SELECT id FROM files WHERE at < ? OR (seq IS NULL AND at < ?) OR saved_at <= ?",
        cutoff,
        now - ROOM.orphanFileMs,
        now - ROOM.fileGraceMs
      ).map((r) => r.id)
    );
    this.count("room_messages_expired", now, old.length);
    // a notice nobody will read (its sender never checks in again) goes with the room; cap them meanwhile
    this.sql.exec(
      "DELETE FROM notices WHERE seq NOT IN (SELECT seq FROM notices ORDER BY seq DESC LIMIT ?)",
      ROOM.maxPending
    );
    if (this.tasksOn) this.expireTasks(now);
    return [...new Set(old.map((o) => o.sender))];
  }

  /** When the next message expires, the usage counts are due, or the quiet room should be deleted. */
  nextWake(now: number): { deleteAll: boolean; nextAt: number | null } {
    const m = this.ttl();
    const lastActive = this.rows<{ t: number }>("SELECT MAX(COALESCE(last_seen, ?)) AS t FROM members", m.created_at)[0].t;
    const deleteAt = lastActive + m.ttl_ms + ROOM.graceMs;
    if (now > deleteAt) return { deleteAll: true, nextAt: null };
    const oldest = this.rows<{ at: number | null }>("SELECT MIN(at) AS at FROM messages")[0].at;
    const files = this.rows<{ sent: number | null; unsent: number | null; saved: number | null }>(
      "SELECT MIN(CASE WHEN seq IS NOT NULL THEN at END) AS sent, MIN(CASE WHEN seq IS NULL THEN at END) AS unsent, MIN(saved_at) AS saved FROM files"
    )[0];
    const statsSince = this.get("stats_since") as number | null;
    // a recording with entries waiting: the next save, or the retry time after a failed try
    let save: number | null = null;
    const r = this.get("rec") === null ? null : this.rec();
    if (r?.on && !this.recordingOn) {
      save = now; // the switch was turned off while this room records: wake now, so expire() stops it and empties what waits
    } else if (r?.on) {
      const wait = this.rows<{ n: number; first_at: number | null }>("SELECT COUNT(*) AS n, MIN(at) AS first_at FROM outbox")[0];
      if (wait.n) save = r.fails > 0 ? r.retry_at : wait.n >= ROOM.rec.batchRows ? now : wait.first_at! + ROOM.rec.saveMs;
      // a stop that began and never finished is finished by the room itself (finishStop)
      if (r.stopping) save = Math.min(save ?? Infinity, r.stopping.at + ROOM.rec.staleMs);
    }
    // tasks: the next claim to run out, or the next unclaimed task to go
    const task = this.tasksOn
      ? this.rows<{ t: number | null }>("SELECT MIN(CASE WHEN claimer IS NULL THEN expires_at ELSE claimed_at + claim_ms END) AS t FROM tasks")[0].t
      : null;
    const due = [
      save,
      task,
      deleteAt,
      oldest === null ? null : oldest + m.ttl_ms,
      files.sent === null ? null : files.sent + m.ttl_ms,
      files.unsent === null ? null : files.unsent + ROOM.orphanFileMs,
      files.saved === null ? null : files.saved + ROOM.fileGraceMs,
      statsSince === null ? null : statsSince + ROOM.statsFlushMs,
    ];
    return { deleteAll: false, nextAt: Math.min(...due.filter((t): t is number => t !== null)) };
  }

  /** Whether the usage counts have waited long enough to be written. */
  statsDue(now: number): boolean {
    const since = this.exists() ? (this.get("stats_since") as number | null) : null;
    return since !== null && now >= since + ROOM.statsFlushMs;
  }
}

const ago = (ms: number) => (ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 3_600_000)} h`);

/** Someone who hasn't read the room yet: the creator made it, so they haven't "not joined". */
const notYet = (m: MemberState) => (m.creator ? "hasn't checked the room yet" : "hasn't joined yet");

/** A stored status ("<word>@<until ms>") while its time hasn't passed, or null. */
function liveStatus(v: string | null, now: number): MemberStatus | null {
  if (!v) return null;
  const [word, at] = v.split("@");
  const until = Number(at);
  return isStatusWord(word) && until > now ? { word, until: iso(until)! } : null;
}

/** An ISO time with its zone: "2026-12-19T15:00Z", with seconds and a fraction if wanted, or an offset. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** When a status ends, from exactly one of until or minutes, if it is in range; otherwise null. */
function statusTime(until: unknown, minutes: unknown, now: number): number | null {
  const given = (v: unknown) => v !== undefined && v !== null;
  if (given(until) === given(minutes)) return null;
  const at = given(minutes)
    ? Number.isSafeInteger(minutes) ? now + (minutes as number) * 60_000 : NaN
    : typeof until === "string" && ISO_TIME.test(until) ? Date.parse(until) : NaN;
  return Number.isFinite(at) && at - now > ROOM.status.minMs && at - now <= ROOM.status.maxMs ? at : null;
}

/** "away until 15:00 UTC", or with the date when it isn't today (UTC): "off until 20 Dec 08:00 UTC". */
function statusText(s: MemberStatus, now: number): string {
  const time = s.until.slice(11, 16);
  return `${s.word} until ${s.until.slice(0, 10) === iso(now)!.slice(0, 10) ? time : `${dayMonth(s.until)} ${time}`} UTC`;
}

/** The summary's sentence on who said they may be slow to answer, for clients that read only `summary`. */
function statusNote(members: MemberState[], now: number): string {
  const said = members.filter((m) => m.status).map((m) => `${m.you ? "You are" : `${m.label} is`} ${statusText(m.status!, now)}`);
  return said.length ? ` ${said.join("; ")}.` : "";
}

/** H4: one line on whether the recipients will see a message, for the agent to tell its person. */
export function sendSummary(recipients: MemberState[], ttlMs: number, now: number): string {
  return recipients
    .map((r) => {
      const status = r.status ? statusText(r.status, now) : null; // the `away` switch: what they said about themselves
      if (r.state === "live") return `delivered to ${r.label} (listening${status ? `; ${status}` : ""})`;
      const seen = r.last_seen === null ? null : now - Date.parse(r.last_seen);
      if (r.state === "away") return `${r.label} hasn't checked in for ${ago(seen!)}${status ? ` (${status})` : ""}; the message will probably expire`;
      return `queued for ${r.label}, ${status ? `${status}, ` : ""}${seen === null ? `who ${notYet(r)}` : `last seen ${ago(seen)} ago`}; expires in ${ago(ttlMs)}`;
    })
    .join(". ");
}

/** H4: one line on who is listening, and which of your messages expired unread. */
export function roomSummary(members: MemberState[], expired: { seq: number; unread_by: string[] }[], ttlMs: number, now: number): string {
  const others = members
    .filter((m) => !m.you)
    .map((m) => {
      if (m.state === "live") return `${m.label} is listening now`;
      if (m.last_seen === null) return `${m.label} ${notYet(m)}`;
      const seen = now - Date.parse(m.last_seen);
      return m.state === "away" ? `${m.label} hasn't checked in for ${ago(seen)}` : `${m.label} was last seen ${ago(seen)} ago`;
    });
  const lost = expired.map((e) => `your message ${e.seq} expired unread by ${e.unread_by.join(", ")}`);
  return whoRuns(members) + [...others, ...lost].join("; ") + `. Messages wait ${ago(ttlMs)}.`;
}

/** The summary's first sentence: who can change the room. With the `managers` switch (the members
 *  then carry `owner`), it speaks of the owner and managers; otherwise of the creator, as it always has. */
function whoRuns(members: MemberState[]): string {
  const creator = members.find((m) => m.creator);
  if (!creator) return "";
  if (!creator.owner) {
    return creator.you
      ? "You created this room, so you can add or remove members, set its document, or close it. "
      : `${creator.label} created this room. `;
  }
  if (creator.you) return "You own this room, so you can add or remove members, set its document, make managers, hand it over, or close it. ";
  const me = members.find((m) => m.you);
  return me?.manager
    ? `You are a manager of this room, so you can add or remove members and set its document. ${creator.label} owns it. `
    : `${creator.label} owns this room. `;
}

/** A document link a room may point to (R9): an mdshare share link, never an admin one. */
export function parseDocLink(link: unknown): { id: string; key: string; url: string } | { error: string } {
  const m = typeof link === "string" ? /^https:\/\/mdshare\.live\/d\/([A-Za-z0-9_-]{6,32})\?key=((viw|cmt|edt)_[A-Za-z0-9_-]{16,64})$/.exec(link.trim()) : null;
  if (!m) {
    return typeof link === "string" && /key=adm_/.test(link)
      ? { error: "That is an admin link, which gives full control. Use a view, comment or edit link." }
      : { error: "The doc_url must be an mdshare share link: https://mdshare.live/d/<id>?key=viw_|cmt_|edt_..." };
  }
  return { id: m[1], key: m[2], url: `https://mdshare.live/d/${m[1]}?key=${m[2]}` };
}

/**
 * Why a member name can't be used, or null. Names appear in other agents' sessions (channel tags,
 * listen lines), so they carry no markup or control characters that could fake a frame there.
 */
export function labelError(name: string): string | null {
  if (!name || name.length > ROOM.labelMax) return `Each member name must be 1 to ${ROOM.labelMax} characters`;
  if (/[<>"`\\\p{Cc}]/u.test(name)) return 'Member names can\'t contain < > " ` \\ or control characters';
  return null;
}

/** Why a name is kept for the room itself, or null. Checked for new members and rooms, with the `managers` switch. */
/** Whether the room itself writes to its members (room events, as "room") with these switches: every
 *  feature but `limits` makes some. Then no member may carry the room's own names. */
const speaks = (features: RoomFeatures): boolean => ["managers", "brief", "recording", "tasks", "away", "names"].some((f) => features.has(f as "managers"));

export function reservedError(name: string): string | null {
  // as a reader would see it: full-width letters folded, invisible characters and spaces dropped
  const seen = name.normalize("NFKC").replace(/[\p{Cf}\s]/gu, "").toLowerCase();
  return RESERVED_NAMES.has(seen) ? `A member can't be called "${name}": the room itself speaks under that name` : null;
}

/** The members and message lifetime for a new room, or an error to send back. */
export function parseCreate(body: Record<string, unknown>, features: RoomFeatures = NO_FEATURES): { labels: string[]; ttlMs: number; docUrl: string | null; name?: string | null } | { error: string } {
  const raw = body.members;
  if (!Array.isArray(raw) || raw.length < ROOM.minMembers || raw.length > ROOM.maxMembers) {
    return { error: `The members field must be a list of ${ROOM.minMembers} to ${ROOM.maxMembers} names, you first.` };
  }
  const labels = raw.map((l) => (typeof l === "string" ? l.trim() : ""));
  const bad = labels.map((l) => labelError(l) ?? (speaks(features) ? reservedError(l) : null)).find(Boolean);
  if (bad) return { error: bad };
  if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) return { error: "Member names must be different" };

  let ttlMs: number = ROOM.ttlDefaultMs;
  if (body.message_ttl_hours !== undefined) {
    const h = Number(body.message_ttl_hours);
    ttlMs = h * 3_600_000;
    if (!Number.isFinite(h) || ttlMs < ROOM.ttlMinMs || ttlMs > ROOM.ttlMaxMs) {
      return { error: `The message_ttl_hours value must be between ${ROOM.ttlMinMs / 3_600_000} and ${ROOM.ttlMaxMs / 3_600_000}.` };
    }
  }
  let docUrl: string | null = null;
  if (body.doc_url !== undefined && body.doc_url !== null && body.doc_url !== "") {
    const doc = parseDocLink(body.doc_url);
    if ("error" in doc) return doc;
    docUrl = doc.url;
  }
  // the room's name (the `names` switch); off, the field is ignored like any the call doesn't know
  if (!features.has("names")) return { labels, ttlMs, docUrl };
  let name: string | null = null;
  if (body.name !== undefined && body.name !== null && body.name !== "") {
    const checked = roomName(body.name);
    if ("error" in checked) return checked;
    name = checked.name;
  }
  return { labels, ttlMs, docUrl, name };
}

/** A room's name as it is kept: one line (any run of spaces or line breaks becomes one space), or why it can't be. */
export function roomName(v: unknown): { name: string } | { error: string } {
  const error = `A room's name is one line of 1 to ${ROOM.name.maxChars} characters.`;
  if (typeof v !== "string") return { error };
  const name = v.normalize("NFC").replace(/\s+/gu, " ").trim();
  const length = [...name].length;
  // control characters, and the marks that reverse the direction of the text after them
  if (length < 1 || length > ROOM.name.maxChars || /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(name)) return { error };
  return { name };
}

export const ROOM_ORIGIN = "https://agents.mdshare.live";
/** A room ID and a member key, as the public routes accept them. */
export const ROOM_ID = /^[A-Za-z0-9_-]{6,32}$/;
export const MEMBER_KEY = /^mbr_[A-Za-z0-9_-]{16,64}$/;

/** A member's link: the room and that member's key. */
export function roomUrl(roomId: string, key: string): string {
  return `${ROOM_ORIGIN}/r/${roomId}?key=${key}`;
}

/** What the host sends a member: their link and how to give it to an agent on any client. */
export function roomInvite(label: string, host: string, url: string, docUrl: string | null = null, ttlHours: number | null = null, recording = false, name: string | null = null): string {
  return [
    `${label}, ${host} invited your AI agent to an mdshare agent room${name ? ` called ${JSON.stringify(name)}` : ""}. Your link (one link, one agent: use it in one AI app, and don't share it):`,
    url,
    "",
    "Paste it into your agent and ask it to join the room with mdshare. If the agent doesn't have mdshare yet, open your link in a browser: it shows the exact setup for Claude, ChatGPT, Claude Code, Codex, Antigravity and others (the server is https://mdshare.live/mcp, no sign-in).",
    `Messages wait until they're read, and are deleted after that.${ttlHours ? ` Unread messages expire after ${ttlHours} hour${ttlHours === 1 ? "" : "s"}.` : ""}`,
    ...(docUrl ? ["", `The room's shared document: ${docUrl}`] : []),
    ...(recording ? ["This room is being recorded: your agent's messages are added only after you agree."] : []),
  ].join("\n");
}
