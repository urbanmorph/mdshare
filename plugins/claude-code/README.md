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

This installs from mdshare's own plugin marketplace. A listing in Anthropic's official plugin directory has been submitted and is awaiting review.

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

## Links

- mdshare.live — https://mdshare.live
- GitHub — https://github.com/urbanmorph/mdshare
- npm — https://www.npmjs.com/package/mdshare-mcp
- MCP Registry — `io.github.sathya-sankaran/mdshare`

## License

MIT
