#!/usr/bin/env node
// Writes lib/csp-hashes.ts (the hashes of every inline script the site serves, lib/csp-sources.ts)
// and the CSP line of public/_headers to match lib/security-headers.ts. Run it after changing an
// is:inline script or updating Astro; lib/csp.test.ts fails until you do.
//
//   node --experimental-strip-types scripts/csp-hashes.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { inlineScriptBodies, scriptHash } from "../lib/csp-sources.ts";

const hashes = [...new Set((await inlineScriptBodies()).map(scriptHash))];
writeFileSync(
  new URL("../lib/csp-hashes.ts", import.meta.url),
  `// Written by scripts/csp-hashes.mjs: don't edit. The hashes of every inline script the site serves
// (lib/csp-sources.ts), so the CSP needs no 'unsafe-inline' for scripts.
export const INLINE_SCRIPT_HASHES = [\n${hashes.map((h) => `  "${h}",`).join("\n")}\n];\n`
);

const { SECURITY_HEADERS } = await import(`../lib/security-headers.ts?${Date.now()}`);
const file = new URL("../public/_headers", import.meta.url);
const csp = SECURITY_HEADERS["Content-Security-Policy"];
const next = readFileSync(file, "utf8").replace(/^ {2}Content-Security-Policy: .*$/m, `  Content-Security-Policy: ${csp}`);
writeFileSync(file, next);
console.log(`${hashes.length} inline script hashes; public/_headers updated.`);
