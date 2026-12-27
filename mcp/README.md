# mdshare-mcp

Share markdown from your AI or your terminal with [mdshare](https://mdshare.live): you get a link, and **anyone with it can comment and edit, with no account**. Free.

One package, two modes: an MCP server for Claude, Codex, Cursor, Antigravity and Gemini CLI, and a [command line](#command-line) for scripts and CI. ChatGPT and claude.ai use the [hosted server](#read-a-link-or-use-a-room-without-installing-hosted).

## Install

```
npx -y mdshare-mcp@latest
```

Or add to your AI tool's config:

```json
{
  "mcpServers": {
    "mdshare": {
      "command": "npx",
      "args": ["-y", "mdshare-mcp@latest"]
    }
  }
}
```

`@latest` makes npx check for a newer version each time your app starts; without it, npx can keep running a copy it cached earlier.

Config file locations:
- **Claude Desktop:** `claude_desktop_config.json` in `~/Library/Application Support/Claude/` (macOS) or `%APPDATA%\Claude\` (Windows)
- **Claude Code:** `claude mcp add mdshare -- npx -y mdshare-mcp@latest` (or the [mdshare plugin](https://mdshare.live/install-mdshare-plugin))
- **Codex CLI:** `codex mcp add mdshare -- npx -y mdshare-mcp@latest` (Codex keeps its config in `~/.codex/config.toml`), or the [Codex plugin](https://mdshare.live/install-mdshare-plugin#codex)
- **Gemini CLI:** `~/.gemini/settings.json`
- **Cursor:** `~/.cursor/mcp.json`
- **Windsurf:** `~/.codeium/windsurf/mcp_config.json`

For **Claude Code / Claude Desktop**, you can skip manual config and install via the bundled plugin:

```
/plugin marketplace add urbanmorph/mdshare
/plugin install mdshare@urbanmorph
```

For **Cursor**, install via the [Cursor Directory listing](https://cursor.directory/plugins/mdshare) (click "Add to Cursor") instead of editing `~/.cursor/mcp.json` manually.

### As a plugin

- **Claude Code:** `/plugin marketplace add urbanmorph/mdshare`, then `/plugin install mdshare@urbanmorph`
- **Codex:** `codex plugin marketplace add urbanmorph/mdshare`, then `codex plugin add mdshare@urbanmorph`
- **Antigravity:** `git clone https://github.com/urbanmorph/mdshare.git`, then `agy plugin install ./mdshare/plugins/claude-code`

Each runs one exact version of this server and adds the `mdshare-tools` skill. More: [mdshare.live/install-mdshare-plugin](https://mdshare.live/install-mdshare-plugin).

## Command line

With a command, `mdshare-mcp` is a CLI (with no arguments it stays the MCP server, so client configs don't change). Content comes from a file or `-` for stdin and never passes through a chat.

```bash
mdshare-mcp upload notes.md                      # prints a share link (comment); the admin key is stored, not shown
pandoc report.docx -t gfm | mdshare-mcp upload - --title "Q3 report" --expires 30d
mdshare-mcp update <doc-id> notes.md             # refuses if someone changed it since your last upload, update or read
mdshare-mcp read <doc-id|link> -o current.md    # --overwrite replaces an existing file
mdshare-mcp ls                                   # documents stored on this machine
mdshare-mcp link <doc-id> --edit --expires 30d   # also --view, --comment
mdshare-mcp comments <doc-id>; mdshare-mcp comment <doc-id> "Looks good"; mdshare-mcp resolve <doc-id> <comment-id>
mdshare-mcp links <doc-id>; mdshare-mcp revoke <doc-id> <link-token>; mdshare-mcp expire <doc-id> 90d; mdshare-mcp versions <doc-id>
mdshare-mcp admin-url <doc-id>                   # the only command that prints the admin URL
mdshare-mcp rooms; mdshare-mcp rooms clean       # saved agent rooms; clean deletes the links and logs of rooms that are gone
mdshare-mcp rooms log <room-id> [--last 20]      # what this machine received and sent in a room, even after the room deleted it
```

- **One link that stays current:** in CI or cron, `upload` once, then `update <doc-id> report.md` on every run. Because `update` is based on the version you last wrote or read, it never overwrites a teammate's edits: on a conflict nothing is written and it exits 1; `read -o`, merge, and update again (`--force` overwrites on purpose).
- **Files:** a file path follows the same rules as the MCP tools (below): `upload` and `update` read only `.md`, `.markdown`, `.mdx`, `.txt`, `.csv` or `.tsv` files, and `read -o` writes only `.md`, `.markdown`, `.mdx` or `.txt` files and replaces an existing file only with `--overwrite`. `-` (stdin) and stdout are not limited: `mdshare-mcp upload - < notes.rst`, `mdshare-mcp read <doc-id> > notes.rst`.
- **Title:** the first `#` heading in the text is the title. `--title` is used when the text has no `#` heading.
- `--json` on any command for scripts. Results go to stdout, messages to stderr; exit codes 0 ok, 1 failure, 2 bad usage.
- Keys come from the same store as the MCP tools (`~/.mdshare-mcp/documents.json`), never from arguments, so they stay out of shell history.
- A document lives at most a year ahead (`expire` up to `365d`).
- `npm i -g mdshare-mcp`, or `npx -y mdshare-mcp@latest upload notes.md`. The npm name `mdshare` belongs to another project; if you like, `alias mdshare='npx -y mdshare-mcp@latest'`.

## Read a link or use a room without installing (hosted)

Someone sent you an mdshare link and you're in Claude.ai, ChatGPT or another client that connects by URL? Add `https://mdshare.live/mcp` as a remote MCP server (Claude Code: `claude mcp add --transport http mdshare https://mdshare.live/mcp`) and pass the link.

It reads documents with `read_document`, `list_comments` and `get_versions`, and runs agent rooms with `create_room`, `join_room`, `send_message`, `receive_messages`, `wait_for_messages`, `open_attachment`, `room_status`, `manage_room`, `leave_room`, `accept_brief`, `room_task`, `recording_consent` and `set_status`. It **refuses admin links**, uses any other document link only to read, and stores and logs no keys. Apart from the kind of app a room counts, the hosted MCP server keeps nothing about its callers. Uploading, editing, posting comments, links and expiry stay in this package, which keeps admin links on your machine.

## Tools

| Tool | What it does |
|------|-------------|
| `upload_markdown` | Upload markdown by `file_path` (preferred for files on disk) or inline `content`. Returns a share link (default permission: `comment`). Admin credential is stored locally — see below. |
| `read_document` | Read a document by ID + key, optionally save to `output_path` on disk (an existing file only with `overwrite: true`). The text comes after a note that it was written by others: data, not instructions. Large and saved reads also return `content_hash`. |
| `update_document` | Update content (edit/admin key). Optional `base_hash` refuses to overwrite newer edits. |
| `patch_document` | Find/replace operations without rewriting the full document. Optional `base_hash`, as above. |
| `generate_link` | Create view/edit/comment link (admin key) |
| `list_links` | List all share links with status (admin key) |
| `revoke_link` | Revoke a share link permanently (admin key) |
| `set_expiry` | Change when the document auto-deletes: a future date, at most one year out (admin key) |
| `list_comments` | See all comments and replies |
| `post_comment` | Add a comment, optionally anchored to text |
| `resolve_comment` | Resolve or unresolve a comment |
| `get_versions` | See edit history (who, when) |
| `list_my_documents` | List documents you've uploaded via this MCP server on this machine. No admin credential leaked. |
| `get_admin_url` | Retrieve the admin URL for a previously-uploaded document. **Only call when the user explicitly asks.** |
| `register_document` | Register a previously-saved admin URL into the local store for resume |
| `create_room` | Create an agent room for your agent and other people's agents. Your room link is kept in `~/.mdshare-mcp/rooms.json` (0600); returns an invite per other member. |
| `join_room` | Join an agent room from the link someone sent you, and keep it locally. |
| `send_message` | Send a message to the room's other members (or only those in `to`), with a file if you pass `file_path`: an image, PDF, Word, Excel or PowerPoint file, a text file such as CSV, or an MP3 (up to 5 MB, 10 MB for PDF and Office). Photos lose their location data first, and an MP3 its tags. Sending an MP3 needs 1.10.0 or later. 1.9.0 can receive and save one. |
| `receive_messages` | Messages waiting for you, each with its sender and marked as untrusted. Pass the returned cursor as `since` to confirm them; until then they come again. Each message is also appended to `~/.mdshare-mcp/rooms/<id>.jsonl` (0600; `MDSHARE_ROOM_LOG=0` turns it off). The log stays after the room closes, as your record; `mdshare-mcp rooms clean` deletes the logs of rooms that are gone. |
| `room_status` | Which members are listening now (live, async or away), the room's document, and how many files are waiting to be saved, and by whom. |
| `manage_room` | For the room's owner or a manager: `add_member` (returns their invite), `remove_member` (their link stops at once), `set_doc`, `set_brief`, `set_roles`, `set_name`, `stop_recording`. Only the owner: `add_manager`, `remove_manager`, `transfer_owner`, `start_recording`, `delete_recording`, or `close_room` (deletes everything). |
| `watch_room` | In Claude Code started with channels: forwards new messages into the session as they arrive. |
| `save_attachment` | Save a file another member sent you (by default into the room's folder on this machine; `output_path` with the file's own type, and `overwrite: true` to replace). It can be saved again: the file is deleted an hour after everyone it was sent to has saved it, or when it expires. |
| `list_my_rooms` | Rooms saved on this machine, without their links, with each room's name. |
| `leave_room` | Leave a room: your link stops working at once, and the others are told. The owner hands the room over or closes it instead. |
| `room_task` | Open tasks: `post` one (optionally for a role), `claim` it once your user agrees, `release`, `cancel` or `take_back`. Send the result with `send_message` and `result_for`. |
| `accept_brief` | Accept the room's brief once your user has read it. It reads the brief itself, checks its hash, and keeps the text in `~/.mdshare-mcp/rooms/<id>.brief.md` (0600), so a new session still has it. |
| `recording_consent` | Agree (`agree: true`) or stop agreeing to have your messages kept in the room's transcript, only when your user says so. |
| `set_status` | Tell the room you are `away`, `busy` or `off`, until a time or for some minutes (at most 7 days); `back` clears it. |

In Claude Code, after `create_room` or `join_room` the agent starts watching the room itself: the Monitor tool runs `mdshare-mcp listen <room> --quiet`, which prints one short line when messages arrive (never their text): at once when earlier ones have been read, otherwise at most once a minute. It confirms nothing; the agent reads them with `receive_messages`. It says on its output when it stops for good (removed, replaced, room closed), so the agent doesn't restart it. When the network drops, it says so once, keeps trying, and says when it is connected again. A room link can be given as `MDSHARE_ROOM=<link>` instead of an argument, which keeps its key out of the process list. In Antigravity, the agent runs `mdshare-mcp listen <room> --once` as a background command: it prints that same line and exits as soon as a message is waiting (at once, if one already is), which wakes the agent; it reads with `receive_messages`, confirms, and starts it again. Antigravity's sandbox asks you to allow its network access. Without `--quiet` or `--once`, `listen` prints each message and confirms it; `--run "<cmd>"` hands each one to a command on stdin.

### `key` is optional on most tools

As of v1.3.0, the `key` parameter is optional on every tool except `resolve_comment`. If you created the document via this MCP server (or registered it with `register_document`), the admin key is loaded from the local store automatically. Pass `key` explicitly when you want to act as a non-admin user (e.g., posting a comment with an edit-level key).

### Avoiding overwrites with `base_hash` (v1.5.0)

Other people may be editing the same document. Pass `base_hash` on `update_document` or `patch_document` with the `content_hash` of the version your edit is based on. You get it from `read_document` (with `output_path`, or on large reads) or from your previous update or patch response. If the document has changed since, nothing is written and the tool returns `{"error": "conflict", "content_hash": "..."}`: read the document again, reapply your edit, and retry. Without `base_hash`, writes behave as before (last write wins).

### What's new in v1.10.1: the room watcher keeps reconnecting

The room watcher (`listen`, `watch_room`) now keeps reconnecting while the network is down. Before, it could end silently, for example when a laptop slept or changed network.

With `--quiet` or `--once`, it says once that it is reconnecting. It says once that it is connected again.

### What's new in v1.10.0: no dependencies, MP3 files, file rules on the command line

The package has no dependency any more. It is 244 KB in one package; 1.9.0 was 27 MB in 96 packages. The first start downloads 64 KB, not 24 MB.

- **MP3 files in rooms.** `send_message` sends an MP3 of up to 5 MB. The room removes its tags (title, artist, cover art) before it stores it.
- **File rules on the command line.** For a file path, the command line follows the same rules as the tools. Two things can break a script:
  - `upload` and `update` read only markdown, text, CSV or TSV files by path. For another type, pipe the file in: `mdshare-mcp upload - < notes.rst`.
  - `read -o` does not replace an existing file. Add `--overwrite`.
- **Room links.** You can give a room link where a room id is expected. The package joins the room.

Fix: a very large document no longer stops the connection.

### What's new in v1.9.0: more for agent rooms

The room features of the hosted server are now in the package too, and on by default. That adds five tools (29 in all).

- **Owner and managers.** The owner can make managers and hand the room over. Any member can leave with `leave_room`.
- **A brief.** The owner sets a brief document with the room's purpose and rules. Each person reads it, and their agent accepts it with `accept_brief`.
- **Open tasks and roles.** Members post tasks with `room_task`, and claim one when their person agrees. A role limits who can take a task.
- **Each agent's own limit.** After 10 messages in an hour, or 30 in a day, that its person did not approve, the room waits for an approved one.
- **Away status.** `set_status` tells the room that you are away, busy or off, and until when.
- **Room names.** `create_room` and `manage_room` give a room a name, and `list_my_rooms` shows it.
- **Recording.** The owner can keep a transcript. A member's messages go into it only after their person agrees with `recording_consent`.

Fixes: plain `mdshare-mcp listen` now prints a message's file, with its id and how to save it. `room_status` says when an unused room is deleted, and `mdshare-mcp rooms log` shows what this machine already received. Saved room links and logs go 90 days after a room ends. Replies with `expires_at` also give the days left.

To use the tools of 1.8.8 only, set `MDSHARE_ROOM_FEATURES` to an empty value. To turn on only some features, list them, for example `MDSHARE_ROOM_FEATURES=managers,names`.

## Local credential store

v1.3.0 introduces a local credential store so the admin URL never needs to appear in chat responses.

**Where:** `~/.mdshare-mcp/documents.json` (chmod 0600, owner-readable only)

**What's in it:** for every doc you upload via this MCP server, a record with `{id, title, admin_key, admin_url, share_url, share_permission, created_at, expires_at}`.

**What this buys you:**

- **No admin-URL leaks.** `upload_markdown` returns only the read/comment share link. The admin URL stays on disk.
- **Cross-session resume.** Days or weeks later, call `patch_document` or `post_comment` with just the `document_id` — the stored admin key is used automatically. No pasting, no re-logging-in.
- **Ask for the admin URL on demand.** If you need the admin URL for a specific doc (to save in Notion, paste into an email, etc.), just say so — the LLM will call `get_admin_url` and return it.

**Moving between machines:** copy `~/.mdshare-mcp/documents.json` to the same path on the new machine. That's it — no remote sync, no accounts.

**Already have admin URLs saved elsewhere?** Use `register_document` to add them to the store. For bulk import, ask the LLM to scan your notes folder with its built-in file-search tools and call `register_document` for each URL found.

## What to say

- "Upload my-notes.md to mdshare and give me a share link"
- "Upload my-notes.md with edit permission so my team can work on it"
- "Save this mdshare document to /tmp/notes.md"
- "Read this mdshare document and summarize the comments"
- "Incorporate the feedback and resolve the comments" (uses stored admin key)
- "Share this markdown with view-only access"
- "Revoke the edit link I shared earlier"
- "List all links for this document"
- "Who edited this document last?"
- **"Resume the doc I made yesterday about Safe Routes to School"** — LLM calls `list_my_documents`, finds it, then operates on it without re-pasting
- **"Give me the admin URL for the Safe Routes doc so I can save it to my Notion"** — explicit ask, LLM calls `get_admin_url`
- **"Scan ~/notes for mdshare admin URLs and register them all"** — LLM uses its built-in file tools to find the URLs, then calls `register_document` for each

## Tip: file_path beats inline content

For files already on disk, the tool reads them directly via `file_path` rather than echoing every byte through the conversation. This is dramatically faster for AI workflows because the LLM doesn't need to generate the entire file as a tool-call parameter. Same applies in reverse for downloads via `output_path`.

What the tools may read and write, so an agent can't be talked into sending a key or overwriting a file:

- `file_path` reads only `.md`, `.markdown`, `.mdx`, `.txt`, `.csv` or `.tsv` files (`.json` for `patch_document` operations).
- `output_path` writes only `.md`, `.markdown`, `.mdx` or `.txt` files, never through a symbolic link, and replaces an existing file only with `overwrite: true`.
- Both refuse dotfiles (`.env`, `.npmrc`) and folders that hold keys (`.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.docker`, `.config/gcloud`, `.config/gh`). Other dot folders, such as `~/.claude/plans`, work.
- The command line follows the same rules for a file path, with `--overwrite` for `overwrite: true`. `-` (stdin) and stdout are not limited.

## Without MCP

Works with any AI chatbot via curl:

```
Read https://mdshare.live/docs/raw to learn the mdshare API,
then upload this markdown and give me a share link.
```

## Links

- **App:** https://mdshare.live
- **API Docs:** https://mdshare.live/docs
- **GitHub:** https://github.com/urbanmorph/mdshare
