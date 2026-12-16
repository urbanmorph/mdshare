#!/usr/bin/env node
// Review reported documents (lib/report.ts) on the production database.
//
//   node --experimental-strip-types scripts/reports.mjs list            reported documents, hidden first
//   node --experimental-strip-types scripts/reports.mjs show <id>       the document and its reports
//   node --experimental-strip-types scripts/reports.mjs delete <id>     delete it, with its reports
//   node --experimental-strip-types scripts/reports.mjs restore <id>    show it again, clear its reports
//
// Add --local to use the local database. Needs CLOUDFLARE_API_TOKEN in .dev.vars and Node 22.
// A deleted document's open pages find it gone at their next save or reload.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { reviewSql } from "../lib/report-review.ts";

const args = process.argv.slice(2);
const local = args.includes("--local");
const [command, id] = args.filter((a) => a !== "--local");

let sql;
try {
  sql = reviewSql(command, id);
} catch (err) {
  console.error(`${err.message}\nUsage: scripts/reports.mjs list | show <id> | delete <id> | restore <id> [--local]`);
  process.exit(1);
}

const devVars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
const token = devVars.match(/^CLOUDFLARE_API_TOKEN=(.*)$/m)?.[1]?.trim();
if (!local && !token) {
  console.error("CLOUDFLARE_API_TOKEN missing from .dev.vars");
  process.exit(1);
}

const out = execFileSync(
  "npx",
  ["wrangler", "d1", "execute", "mdshare-db", local ? "--local" : "--remote", "--json", "--command", sql],
  { env: { ...process.env, CLOUDFLARE_API_TOKEN: token }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
);
const results = JSON.parse(out);

if (command === "list") {
  const rows = results[0]?.results ?? [];
  if (!rows.length) console.log("No reported documents.");
  for (const r of rows) {
    console.log(`${r.id}  ${r.hidden_at ? "HIDDEN" : "visible"}  ${r.reports} reports (${r.verified} checked)  ${r.reasons}  ${r.source}  ${r.title}`);
  }
} else if (command === "show") {
  const doc = results[0]?.results?.[0];
  if (!doc) {
    console.log(`No document ${id}.`);
  } else {
    console.log(`${doc.id}  ${doc.title}\nsource ${doc.source}, made ${doc.created_at}, edited ${doc.updated_at}, ${doc.hidden_at ? `hidden ${doc.hidden_at}` : "visible"}\n`);
    for (const r of results[1]?.results ?? []) console.log(`report: ${r.reason}${r.verified ? "" : " (unchecked)"} ${r.created_at}${r.note ? `: ${r.note}` : ""}`);
    console.log(`\n----- content -----\n${doc.content}`);
  }
} else {
  const found = results[0]?.results?.[0]?.found;
  console.log(found ? `${command}: done (${id}).` : `${command}: no document ${id}; nothing changed.`);
}
