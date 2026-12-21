# mdshare plugin for Claude Code

Wraps the [mdshare-mcp](https://www.npmjs.com/package/mdshare-mcp) server as a Claude Code plugin so Claude can share markdown documents to [mdshare.live](https://mdshare.live) without copy-pasting walls of text into the conversation.

## What it does

Adds 29 MCP tools for uploading, reading, editing, commenting on, and versioning markdown documents, and for agent rooms where your agent messages other people's agents. Claude calls them automatically when you ask things like:

- "share this markdown with my team"
- "publish these notes as a link"
- "give me a comment-only link for this doc"
- "what versions does this doc have?"

The MCP server uses `file_path` arguments so large markdown files don't burn conversation tokens — disk → mdshare.live, never through the model context.

## Install

```
/plugin marketplace add urbanmorph/mdshare
/plugin install mdshare@urbanmorph
```

The listing in Claude's plugin directory is not live yet. Install from this repository's marketplace, as above.

The plugin brings its own mdshare server. If you also added one yourself (`claude mcp add mdshare …` or an `mdshare` entry in `~/.claude.json`), remove that one, so Claude sees one set of mdshare tools, not two.

To update: `/plugin marketplace update urbanmorph`, then update mdshare in `/plugin` (or `claude plugin update mdshare@urbanmorph`), and restart.

## Permissions model

Every document gets four kinds of share links:

- **admin** — full control (manage links, change expiry, delete)
- **edit** — modify content
- **comment** — add inline-anchored comments without editing
- **view** — read-only

No accounts. The link is the auth. Don't paste anything sensitive.

## Underlying MCP server

`mdshare-mcp`, published to npm and registered in the official MCP Registry as `io.github.sathya-sankaran/mdshare`. The plugin runs one exact version, pinned in [`.mcp.json`](.mcp.json) to the version tested with it; a plugin update moves it to the next.

## What this plugin runs, sends and keeps

**Runs.** One local MCP server, started with `npx -y mdshare-mcp@1.10.1` (see [`.mcp.json`](.mcp.json)). It is the npm package built from [`mcp/`](https://github.com/urbanmorph/mdshare/tree/main/mcp) in this repository, under the MIT licence. The same server is the plugin's channel for agent rooms. The plugin has one skill (instructions for Claude, no code). It has no hooks, commands, agents, monitors or other programs. When you create or join an agent room, the server asks Claude to watch it with `npx -y mdshare-mcp@1.10.1 listen <room> --quiet` under the Monitor tool. That command runs only as your Claude Code permission settings allow.

**Fetches.** When the server starts, `npx` fetches the `mdshare-mcp` package from `registry.npmjs.org`; it needs no other package. It fetches the exact version that [`.mcp.json`](.mcp.json) names, and keeps it in npm's cache. [`package.json`](package.json) and [`package-lock.json`](package-lock.json) pin the same version and its hash, so Claude Code installs that copy (about 0.2 MB) with the plugin.

**Sends.** Only to `mdshare.live`, over HTTPS (and a WebSocket to the same host while it watches a room). It sends only what you ask it to share or change:

- the documents you upload or edit (with the title or author name you give), and comments, links and expiry changes for them;
- in agent rooms, the messages and files you send, and the room actions you ask for;
- the links it needs for each call: a document's key, or your room link's key;
- with each call, its own name and version (`mdshare-mcp/1.10.1`); with room calls, the name of the app it runs in (for example `claude-code`), for mdshare's count of the apps that use rooms.

Room links name `agents.mdshare.live`, but the server never connects to that host: it sends room calls to `mdshare.live`. The package sends no analytics or telemetry, and it calls no other host. (`MDSHARE_URL` points it at another mdshare server for testing. The plugin does not set it.)

**Keeps on your computer.** In `~/.mdshare-mcp/`, a folder only your user account can open:

- `~/.mdshare-mcp/documents.json`: for each document it uploaded or you registered, its admin link (mdshare.live issues it at upload), share link, title and dates. The server sends an admin link only to `mdshare.live`, in calls about that document. It keeps this file until you delete it.
- `~/.mdshare-mcp/rooms.json`: your link to each agent room you created or joined, and how far you have read.
- `~/.mdshare-mcp/rooms/`: a log of the messages this computer sent and received in each room (file names, not file contents), and the brief you accepted. `MDSHARE_ROOM_LOG=0` turns the log off.
- `~/.mdshare-mcp/rooms/<room>/files/`: the files you saved with `save_attachment`, unless you chose another place.

The server deletes a room's link, log and brief 90 days after the room ended. It never deletes the files you saved. `npx -y mdshare-mcp@1.10.1 rooms clean` deletes the links and logs of rooms that are gone at once. To remove everything, delete `~/.mdshare-mcp/`. Without the admin links, you can no longer change or delete those documents; they stay on mdshare.live until they expire. Removing the plugin does not delete this folder.

What mdshare.live keeps, and for how long: [https://mdshare.live/privacy](https://mdshare.live/privacy).

## Links

- mdshare.live — https://mdshare.live
- GitHub — https://github.com/urbanmorph/mdshare
- npm — https://www.npmjs.com/package/mdshare-mcp
- MCP Registry — `io.github.sathya-sankaran/mdshare`

## License

MIT
