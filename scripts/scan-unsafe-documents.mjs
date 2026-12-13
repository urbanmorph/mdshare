#!/usr/bin/env node
// Read-only: which stored documents would the current sanitizer change? Documents saved before a
// sanitizer fix keep what the old one let through (e.g. a script URL in a reference definition,
// fixed 2026-12-13). This only reads: it lists document ids and what changed, never content, and
// writes nothing. Rewriting them is a separate, deliberate step.
//
// Usage:  node --experimental-strip-types scripts/scan-unsafe-documents.mjs
// Needs CLOUDFLARE_API_TOKEN in .dev.vars and Node 22.

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { sanitizeMarkdown } from "../lib/sanitize.ts";

const devVars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
const token = devVars.match(/^CLOUDFLARE_API_TOKEN=(.*)$/m)?.[1]?.trim();
if (!token) {
  console.error("CLOUDFLARE_API_TOKEN missing from .dev.vars");
  process.exit(1);
}

// candidates only: documents whose text mentions a scheme the sanitizer refuses
// (entity-encoded schemes such as java&#x73;cript: become live URLs once parsed, so '&#' counts too)
const sql = "SELECT id, content FROM documents WHERE content LIKE '%script:%' OR content LIKE '%data:%' OR content LIKE '%&#%'";
const out = execSync(`npx wrangler d1 execute mdshare-db --remote --json --command "${sql}"`, {
  env: { ...process.env, CLOUDFLARE_API_TOKEN: token },
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
});
const rows = JSON.parse(out)[0]?.results ?? [];
let changed = 0;
for (const { id, content } of rows) {
  const clean = await sanitizeMarkdown(content);
  if (clean.trim() === content.trim()) continue;
  changed++;
  const schemes = [...new Set((content.match(/\b(javascript|vbscript|data):/gi) ?? []).map((s) => s.toLowerCase()))];
  console.log(`${id}: would change (mentions ${schemes.join(", ")}; ${content.length} -> ${clean.length} chars)`);
}
console.log(`${rows.length} candidate documents; ${changed} would change.`);
