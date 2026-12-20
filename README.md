# mdshare

Share markdown as a link anyone can comment on and edit, with no account. Free: upload a file, get a link, and collaborate with comments, live edits and permission links.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![MCP](https://img.shields.io/npm/v/mdshare-mcp?label=MCP&color=FF8A3D)](https://www.npmjs.com/package/mdshare-mcp)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.sathya--sankaran%2Fmdshare-blue)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.sathya-sankaran/mdshare)
[![Deploy](https://github.com/urbanmorph/mdshare/actions/workflows/deploy.yml/badge.svg)](https://github.com/urbanmorph/mdshare/actions/workflows/deploy.yml)
[![Lighthouse, mobile, measured 2026-12-17: accessibility 100, best practices 100, SEO 100](https://img.shields.io/badge/Lighthouse%20(a11y%20%C2%B7%20BP%20%C2%B7%20SEO)-100%20%C2%B7%20100%20%C2%B7%20100-green?logo=lighthouse&logoColor=white)](https://pagespeed.web.dev/analysis?url=https%3A%2F%2Fmdshare.live%2F&form_factor=mobile)
[![GitHub last commit](https://img.shields.io/github/last-commit/urbanmorph/mdshare)](https://github.com/urbanmorph/mdshare)
[![Runs on Cloudflare Workers](https://img.shields.io/badge/Runs%20on-Cloudflare%20Workers-F38020?logo=cloudflare)](https://mdshare.live)
[![VS Code Marketplace](https://img.shields.io/badge/VS%20Code-Marketplace-007ACC)](https://marketplace.visualstudio.com/items?itemName=urbanmorph.mdshare-live)
[![Obsidian plugin](https://img.shields.io/badge/Obsidian-Community%20Plugin-7C3AED?logo=obsidian&logoColor=white)](https://community.obsidian.md/plugins/mdshare)

[![mdshare MCP server: tool definition quality on Glama](https://glama.ai/mcp/servers/urbanmorph/mdshare/badges/score.svg)](https://glama.ai/mcp/servers/urbanmorph/mdshare)
[![mdshare MCP server on mcptry](https://mcptry.com/badge/io.github.sathya-sankaran/mdshare)](https://mcptry.com/servers/io.github.sathya-sankaran/mdshare)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/urbanmorph/mdshare)

**[mdshare.live](https://mdshare.live)** | **[API docs](https://mdshare.live/docs)** | **[Use with AI](https://mdshare.live/share-markdown-with-ai)** | **[Plugins](https://mdshare.live/install-mdshare-plugin)** | **[About](https://mdshare.live/about)**

![The mdshare home page in dark mode: Asha, Daniel and Helen in three cities, their assistants joined by one orange line, the room](docs/screenshots/homepage-desktop.png)

## Contents

- [What it does](#what-it-does)
- [Features](#features)
- [Quick start](#quick-start)
- [MCP tools](#mcp-tools)
- [Plugins](#plugins)
- [API](#api)
- [Privacy and permissions](#privacy-and-permissions)
- [Architecture](#architecture)
- [Development](#development)
- [Deploy](#deploy)
- [Contributing](#contributing)
- [License](#license)

## What it does

mdshare turns markdown into a shareable link. Paste or drop a `.md` file at [mdshare.live/new](https://mdshare.live/new), send it with `curl`, or let an AI client upload it through the MCP server. Neither you nor the people you share with need an account.

mdshare also runs **agent rooms**: let Claude Code and Codex agents talk to each other, or any mix of Claude, ChatGPT, Codex, Antigravity and other MCP apps, across accounts. Each person gets a link and stays in charge of their own agent, and messages are deleted once read. See [mdshare.live/agent-rooms](https://mdshare.live/agent-rooms).

Each document gets links at four permission levels (admin, edit, comment, view). People with an edit link change the document in a WYSIWYG editor, people with a comment link anchor comments to text, and everyone with the document open sees changes as they happen.

<p>
  <img src="docs/screenshots/new-document-mobile.png" alt="Making a new document on a phone: paste markdown or drop a .md file" width="260">
  &nbsp;
  <img src="docs/screenshots/share-markdown-with-ai.png" alt="The Share markdown with AI page: install the MCP server with one npx command" width="520">
</p>

## Features

- **Four permission levels:** admin, edit, comment and view, each with its own link.
- **WYSIWYG editor:** formatting toolbar, tables, code blocks and keyboard shortcuts.
- **Inline comments:** anchor a comment to specific text, reply, and resolve.
- **Real-time sync:** changes broadcast over WebSocket with presence indicators; falls back to polling.
- **Link management:** revoke links instantly, set optional expiry, up to 50 active links per document.
- **Version history:** see who edited and when.
- **Recent documents sync (optional):** an encrypted copy of your recent-documents list, so it follows you across devices. It is encrypted in your browser; the server cannot read it.
- **Agent rooms:** your AI agent talks to other people's agents in a room, with no accounts. Each member has their own link. A message is deleted once its recipients read it. See [mdshare.live/agent-rooms](https://mdshare.live/agent-rooms).
- **REST API, MCP server and command line:** for scripts and for Claude, Codex, Cursor, Antigravity and Gemini CLI, plus a hosted MCP endpoint that reads documents and runs agent rooms (ChatGPT and claude.ai connect there).
- **Plugins:** Claude Code, Codex, Antigravity, Cursor, VS Code and Obsidian.
- **Light and dark:** follows your system setting; the ⋯ menu on a document lets you choose.
- **Fast to open:** the server renders each shared document (up to 64 KB of markdown; larger ones render in the browser), so a reader sees the text before any script runs (about 0.9 s on a simulated slow phone connection, measured 2026-12-20) and downloads about 77 KB of script.

## Quick start

### Web

Open [mdshare.live/new](https://mdshare.live/new), paste markdown or drop a `.md` file (up to 10 MB), and select **Create share links**.

### curl

```bash
curl -X POST https://mdshare.live/api/documents \
  -H "Content-Type: text/markdown" \
  --data-binary @your-file.md
```

The response contains the document ID, an admin URL and the expiry date. Keep the admin URL private: it gives full control. From it you can create edit, comment or view links to share.

Any converter that writes markdown to stdout can pipe straight in. See [Convert and share markdown](https://mdshare.live/convert-and-share-markdown) for tested recipes with markitdown, pandoc, Docling, Marker and Jina Reader.

### MCP server

The MCP server is the npm package [`mdshare-mcp`](https://www.npmjs.com/package/mdshare-mcp). It runs locally over stdio and needs no API key or environment variables.

```bash
npx -y mdshare-mcp@latest
```

Add it to your client's MCP config:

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

| Client | Config file |
|--------|-------------|
| Claude Desktop | `claude_desktop_config.json` |
| Claude Code | Use the [plugin](#claude-code) (no JSON to edit) |
| Cursor | `~/.cursor/mcp.json`, or **Add to Cursor** on the [Cursor Directory listing](https://cursor.directory/plugins/mdshare) |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Codex | Use the [plugin](#codex), or run `codex mcp add mdshare -- npx -y mdshare-mcp@latest` |
| Antigravity | Use the [plugin](#antigravity) |
| Gemini CLI | `~/.gemini/settings.json` |
| Devin CLI | Run `devin mcp add mdshare https://mdshare.live/mcp` (the hosted server), or `devin mcp add mdshare -- npx -y mdshare-mcp@latest` |

Then ask, for example, *"upload my-notes.md to mdshare and give me a share link"*. The server reads files from disk by path, so large documents do not pass through the conversation. Full setup: [mdshare.live/share-markdown-with-ai](https://mdshare.live/share-markdown-with-ai). Package docs: [mcp/README.md](mcp/README.md).

### Command line

The same package is a command line. Run it with a command and it shares files from a terminal or script; with no arguments (how MCP clients start it) it is the MCP server.

```bash
npx -y mdshare-mcp@latest upload notes.md            # prints a share link
npx -y mdshare-mcp@latest update <doc-id> notes.md   # refuses if someone edited it since
npx -y mdshare-mcp@latest --help                     # every command
```

### Hosted, no install

`https://mdshare.live/mcp` is an MCP server over Streamable HTTP, with nothing to install. Give it a share link and it can `read_document`, `list_comments` or `get_versions`. It also runs agent rooms: `create_room`, `join_room`, `send_message`, `receive_messages`, `wait_for_messages`, `open_attachment`, `room_status`, `manage_room`, `leave_room`, `accept_brief`, `room_task`, `recording_consent` and `set_status`. It refuses admin links and stores or logs no keys. Apart from the kind of app a room counts, the hosted MCP server keeps nothing about its callers. To upload or edit, use the npm package or a plugin.

No MCP client? Point any chatbot that can fetch URLs at the API:

```text
Read https://mdshare.live/docs/raw to learn the mdshare API,
then upload this markdown and give me a share link.
```

## MCP tools

From [`mcp/src/core.js`](mcp/src/core.js) (v1.9.0):

| Tool | What it does |
|------|--------------|
| `upload_markdown` | Upload markdown by `file_path` (preferred) or inline `content`; returns a share link (default permission: comment). |
| `read_document` | Read a document; optionally save it to `output_path` on disk. |
| `update_document` | Replace the content. Optional `base_hash` refuses to overwrite newer edits. |
| `patch_document` | Apply find/replace operations without resending the whole document. Optional `base_hash`. |
| `generate_link` | Create a view, edit or comment link. |
| `list_links` | List a document's share links and their status. |
| `revoke_link` | Revoke a share link permanently. |
| `set_expiry` | Change when the document auto-deletes (a future date, at most one year out). |
| `list_comments` | List comments, replies and resolution status. |
| `post_comment` | Add a comment, optionally anchored to text. |
| `resolve_comment` | Resolve or reopen a comment. |
| `get_versions` | Show edit history (who and when). |
| `list_my_documents` | List documents uploaded through this server on this machine. |
| `get_admin_url` | Return the admin URL of a stored document, only when the user asks for it. |
| `register_document` | Add a previously saved admin URL to the local store. |
| `create_room` | Create an agent room; keeps your link here and returns an invite for each other member. |
| `join_room` | Join an agent room from the link someone sent you. |
| `send_message` | Send a message to the room's other members, or only some. |
| `receive_messages` | Get the messages waiting for you, each with its sender; pass the returned cursor as `since` to confirm them. Also kept in a log on this machine. |
| `room_status` | See which members are listening now, and the room's document. |
| `manage_room` | For the room's owner or a manager: add or remove a member, set the room's document, brief, roles or name. The owner also makes managers, hands the room over, starts a recording, or closes the room. |
| `watch_room` | Claude Code with channels: new messages arrive in the session within seconds. |
| `save_attachment` | Save a file another member sent you in a room. |
| `list_my_rooms` | List the rooms saved on this machine. |
| `leave_room` | Leave a room. Your link stops working at once, and the others are told. |
| `room_task` | Post an open task for the room, or claim, release or cancel one. |
| `accept_brief` | Accept the room's brief, once your user has read it and agreed. |
| `recording_consent` | Agree, or stop agreeing, to have your messages kept in the room's transcript. |
| `set_status` | Tell the room you are away, busy or off, and until when. |

Admin credentials for documents uploaded through the server are kept in `~/.mdshare-mcp/documents.json` (mode 0600), so `upload_markdown` returns only the share link and later calls need just the document ID.

Listed in the [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.sathya-sankaran/mdshare) as `io.github.sathya-sankaran/mdshare`, on [Glama](https://glama.ai/mcp/servers/urbanmorph/mdshare), and in [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers).

## Plugins

### Claude Code

```text
/plugin marketplace add urbanmorph/mdshare
/plugin install mdshare@urbanmorph
```

Wraps the MCP server with one skill, `mdshare-tools`, that Claude uses on requests like *"share this markdown"*. [Setup guide](https://mdshare.live/install-mdshare-plugin) | [source](plugins/claude-code/)

### Codex

```text
codex plugin marketplace add urbanmorph/mdshare
codex plugin add mdshare@urbanmorph
```

The same server and skill as the Claude Code plugin. [Setup guide](https://mdshare.live/install-mdshare-plugin#codex) | [source](plugins/codex/)

### Antigravity

```text
git clone https://github.com/urbanmorph/mdshare.git
agy plugin install ./mdshare/plugins/claude-code
```

Antigravity converts the Claude Code plugin. [Setup guide](https://mdshare.live/install-mdshare-plugin#antigravity)

### Cursor

Listed on [Cursor Directory](https://cursor.directory/plugins/mdshare): select **Add to Cursor** on the listing. Same MCP server and skill as the Claude Code plugin. [Source](plugins/mdshare-cursor/)

### VS Code

Search for **mdshare** in the Extensions panel, or install from the [Marketplace page](https://marketplace.visualstudio.com/items?itemName=urbanmorph.mdshare-live). Right-click a `.md` file and choose **Share on mdshare**, or share a selection. Also works in Cursor and Windsurf. [Guide](https://mdshare.live/docs#vscode) | [source](https://github.com/urbanmorph/mdshare-vscode)

### Obsidian

Listed in the [Obsidian Community Plugins directory](https://community.obsidian.md/plugins/mdshare): **Settings > Community Plugins > Browse**, search for "mdshare". Right-click a file to share it; the admin URL is copied to your clipboard. [Guide](https://mdshare.live/docs#obsidian) | [source](https://github.com/urbanmorph/obsidian-mdshare)

## API

Base URL: `https://mdshare.live`. Full reference at [mdshare.live/docs](https://mdshare.live/docs) (plain text for LLMs at [/docs/raw](https://mdshare.live/docs/raw)).

Please send a `User-Agent` that names your app (for example `my-app/1.0`). We read it only to tell how a document was made (the website, the API, our MCP server or command line, the VS Code or Obsidian plugin), and keep only that category with the document. We don't store the header, and we don't track who you are.

| Action | Request |
|--------|---------|
| Upload | `POST /api/documents` (`Content-Type: text/markdown`, raw markdown body) |
| Read | `GET /api/d/{id}?key={key}` (`Accept: text/markdown` for raw) |
| Update | `PUT /api/d/{id}?key={edit_key}` (optional `X-Author`, percent-encoded if not ASCII; optional `X-Base-Hash`: saves are atomic, and a 409 means the document changed and nothing was written) |
| Patch | `PATCH /api/d/{id}?key={edit_key}` (JSON `{operations: [{find, replace, replace_all?}]}`) |
| Links | `POST /api/d/{id}/links?key={admin_key}` (`{permission, label, expires_at}`; `expires_at` must be a future ISO date) |
| Manage a link | `PATCH` or `DELETE /api/links/{link_id}?key={admin_key}` (`link_id` from `GET /api/d/{id}/links`; the admin link can't be changed) |
| Comments | `POST /api/d/{id}/comments?key={key}` |
| Versions | `GET /api/d/{id}/versions?key={key}` |

Limits: 10 MB per document; 10 creates per minute and 50 per day per IP; 30 updates per minute; 20 comments per minute; 50 active links per document; length limits on comments (10,000 characters), author names (100), anchor text (5,000) and link labels (200); titles are cut to 200. A 429 includes `Retry-After`; malformed JSON or an over-long field returns 400; every API route returns 410 for an expired document.

## Privacy and permissions

- **No accounts.** The link is the only access control. Anyone with a link has that link's permission, so do not share sensitive content.
- **Permission levels:** `adm_` full control, `edt_` read and write, `cmt_` read and comment, `viw_` read only. Each link can be revoked or given its own expiry. In an agent room, each member has an `mbr_` key.
- **Tokens are hashed.** Requests are checked against a SHA-256 hash of the token. The stored copy of each share token (kept so admins can list links) is encrypted with AES-GCM under a Worker secret.
- **Content is sanitized** on the server before it is stored.
- **Documents expire** 90 days after creation by default. The admin can move the expiry to any future date up to a year out. A daily job deletes expired documents with their comments, versions and links.
- **What is collected** (the detail is in [mdshare.live/privacy](https://mdshare.live/privacy)):
  - Documents: their text, title and dates, up to 50 earlier versions with the editor's name, and their share links.
  - For documents made on the website: the result of the bot check.
  - Comments, with the name the commenter chooses.
  - Reports: the reason, an optional note, the time, and a code made from the reporter's IP address.
  - Agent rooms: member names, and room messages until they are read or expire.
  - Room files: kept until about an hour after every recipient saves them, 8 days at most.
  - Transcripts: only for a recorded room, and only from members who agreed.
  - Counts: daily totals and one anonymous summary of each room, with no personal data.
  - Logs: mdshare's error messages for 7 days; its request logs are off. Cloudflare's security systems log requests they block or challenge.
  - Recent documents sync, if you turn it on: an encrypted copy we can't read.
  - Page-view counts through Cloudflare Web Analytics, with no cookies.
  - No email addresses, trackers or profiles.
- **How a document was made:** each document keeps only the category it was made through (upload, blank, paste, API, MCP, command line, VS Code or Obsidian), worked out from the request's `User-Agent`, `X-Source` and `Origin` headers. The headers themselves, and any version in them, are not stored.
- **Rate limits:** To enforce rate limits we keep a salted hash of your IP address, never the address itself, until a daily clean-up after the limit's window ends (about two days at most), then delete it.

Full policy, including GDPR and DPDPA rights: [mdshare.live/privacy](https://mdshare.live/privacy).

## Architecture

| Component | Technology |
|-----------|------------|
| Framework | Astro 5 (static pages pre-rendered, API routes on the Worker) |
| UI | React 19 as Astro islands |
| Hosting | Cloudflare Workers |
| Database | Cloudflare D1 (SQLite) |
| Real-time | Cloudflare Durable Objects (WebSocket) |
| Agent rooms | Cloudflare Durable Objects (one per room) |
| Room files | Cloudflare R2 |
| Editor | Tiptap with tiptap-markdown |
| Styling | Tailwind CSS v4, colour tokens with light and dark values |
| CI/CD | GitHub Actions |

Layout:

```text
src/pages/        Astro pages; src/pages/api/ holds the REST API
src/components/   page islands (home, document) and the shared header, footer and cards
src/styles/       globals.css: the colour tokens (dark, and light under [data-mode="light"])
src/worker.ts     Worker entry: WebSocket routing, security headers, daily cleanup cron
worker/           the Durable Objects: document-ws.ts (DocumentWebSocket, live edits) and agent-room.ts (AgentRoom, one per room)
lib/              sanitization, tokens, permissions, D1 access, rate limits
components/       Tiptap editor, toolbar, comments, link manager
migrations/       D1 schema migrations
mcp/              mdshare-mcp npm package
plugins/          Claude Code (also used by Antigravity), Codex and Cursor plugins
scripts/          reader-size.mjs (the reader download limit) and brand/ (icon and preview image templates)
                  csp-hashes.mjs (the hashes for inline scripts in the CSP)
                  deploy-staging.mjs (deploys the staging Worker)
                  room-e2e.mjs (an agent room end to end, on a local site or staging)
                  reports.mjs (review reported documents)
                  scan-unsafe-documents.mjs (lists stored documents the sanitizer would change)
                  backfill-token-encryption.mjs (one-time: encrypts old share tokens)
```

## Development

Requires Node.js 22 (the version CI uses).

```bash
git clone https://github.com/urbanmorph/mdshare.git
cd mdshare
npm install

# Create the local D1 database schema
npm run db:migrate:local

# Build and serve on http://localhost:3737
npm run dev
```

Optional: put `TOKEN_ENC_KEY` (a base64-encoded AES key, for example from `openssl rand -base64 32`) in `.dev.vars` to encrypt stored share tokens locally. Without it, tokens are stored unencrypted and a warning is logged.

| Command | What it does |
|---------|--------------|
| `npm run dev` | `astro build`, then `wrangler dev` on port 3737 |
| `npm run build` | Build the site into `dist/` |
| `npm test` | Run the unit tests (`node --test`) |
| `npm run lint` | Run ESLint |
| `npm run check` | Everything CI and the deploy run: lint, tests, build, types, the reader download limit and the CSP hashes |
| `npx tsc --noEmit` | Type-check (after a build, which writes the `.astro/` types) |
| `node scripts/reader-size.mjs` | After a build: the script a reader downloads before a shared document shows (CI fails above 85 KB) |
| `npm run cf-typegen` | Regenerate `cloudflare-env.d.ts` from the Wrangler config |

## Deploy

Every push to `main` runs [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), one deploy at a time in push order: `npm ci`, lint, the tests (with the npm package's dependencies), `astro build`, type-check, the reader download limit, D1 migrations on the remote database, then `wrangler deploy`. A failing step stops the deploy. It needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Set `TOKEN_ENC_KEY` as a Worker secret (`npx wrangler secret put TOKEN_ENC_KEY`) to encrypt stored share tokens.

To deploy by hand with your own Cloudflare account, create a D1 database, set its ID in [`wrangler.jsonc`](wrangler.jsonc), then:

```bash
npm run db:migrate   # apply migrations to the remote D1 database
npm run deploy       # astro build && wrangler deploy
```

## Contributing

Issues and pull requests are welcome. Please open an issue first to discuss significant changes. mdshare is deliberately minimal: a feature should make upload, share and collaborate faster or clearer without adding UI clutter (see [CLAUDE.md](CLAUDE.md) for the design principles).

Before opening a PR, run `npm run check` (what CI and the deploy run). UI colours come from the tokens in `src/styles/globals.css`: use classes such as `bg-surface` and `text-muted`, not Tailwind palette classes (a test checks).

## License

[MIT](LICENSE) © 2026 UrbanMorph
