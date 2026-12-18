// Deploys the staging Worker (wrangler.jsonc, env.staging): `npm run deploy:staging`.
//
// Staging is a full copy of the site on a workers.dev address, with its own database, file bucket
// and rooms. Two things must hold for it, and this script is where they are made to hold:
//
// 1. Search engines keep out. A second copy of every page would compete with mdshare.live. Static
//    pages are served without running the Worker, so the header can't come from code: it is added
//    to the built _headers file, and robots.txt is replaced. Only the build output changes; the
//    live site's deploy (CI) builds its own.
// 2. It is never the live site. The Worker's name is checked before anything is uploaded.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });

/** The staging block of wrangler.jsonc (comments stripped: no value in the file contains "//"). */
export function stagingConfig(text) {
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  return config.env?.staging ?? null;
}

/** The built _headers, with every path told to stay out of search engines. */
export function withNoindex(headers) {
  const rule = "/*\n  X-Robots-Tag: noindex, nofollow\n";
  return headers.includes("X-Robots-Tag: noindex") ? headers : `${headers.trimEnd()}\n\n${rule}`;
}

export const STAGING_ROBOTS = "# The staging copy of mdshare.live. Nothing here is for search engines.\nUser-agent: *\nDisallow: /\n";

if (import.meta.url === `file://${process.argv[1]}`) {
  const staging = stagingConfig(readFileSync("wrangler.jsonc", "utf8"));
  if (staging?.name !== "mdshare-staging" || staging.d1_databases?.[0]?.database_name !== "mdshare-staging-db") {
    console.error("wrangler.jsonc has no staging Worker named mdshare-staging with its own database. Nothing was deployed.");
    process.exit(2);
  }
  run("npx", ["astro", "build"]);
  writeFileSync("dist/_headers", withNoindex(readFileSync("dist/_headers", "utf8")));
  writeFileSync("dist/robots.txt", STAGING_ROBOTS);
  run("npx", ["wrangler", "d1", "migrations", "apply", "mdshare-staging-db", "--env", "staging", "--remote"]);
  run("npx", ["wrangler", "deploy", "--env", "staging"]);
}
