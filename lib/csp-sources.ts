// The inline scripts the site serves, from their sources, for the CSP's hashes (lib/csp-hashes.ts,
// written by scripts/csp-hashes.mjs). Node only: tests and the script use it, never the Worker.
// - our own is:inline scripts, which Astro writes into the page exactly as they are in the file;
// - Astro's island starters (runtime/client/*.prebuilt.js and astro-island.prebuilt.js), which it
//   writes into a page that has an island, exactly as exported.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const ROOT = new URL("../", import.meta.url);
/** The files with is:inline scripts. A new one goes here, or its page breaks (csp test). */
export const INLINE_SCRIPT_FILES = ["src/layouts/Layout.astro", "src/components/SiteHeader.astro"];
const DIRECTIVES = ["idle", "load", "media", "only", "visible"];

/** Each `<script is:inline>` body in an .astro file, exactly as written. */
export function inlineScripts(astroSource: string): string[] {
  return [...astroSource.matchAll(/<script is:inline>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

/** Every inline script body the site can serve. */
export async function inlineScriptBodies(): Promise<string[]> {
  const ours = INLINE_SCRIPT_FILES.flatMap((f) => inlineScripts(readFileSync(new URL(f, ROOT), "utf8")));
  const astro = dirname(createRequire(import.meta.url).resolve("astro/package.json"));
  const prebuilt = [join(astro, "dist/runtime/server/astro-island.prebuilt.js"),
    ...DIRECTIVES.map((d) => join(astro, `dist/runtime/client/${d}.prebuilt.js`))];
  const theirs = await Promise.all(prebuilt.map(async (f) => ((await import(f)) as { default: string }).default));
  return [...ours, ...theirs];
}

/** A script body's CSP source: 'sha256-…'. */
export const scriptHash = (body: string) => `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;
