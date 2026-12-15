import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contrast, themeTokens } from "../../lib/test-theme-tokens.ts";

// The UI uses colour tokens (bg-surface, text-muted, …) defined once in globals.css, so a
// theme changes only the token values. These tests keep palette classes out of the source.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE_DIRS = ["src", "components", "lib"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|astro)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}
const FILES = SOURCE_DIRS.flatMap((d) => sourceFiles(resolve(ROOT, d)));

const TOKENS = themeTokens();

const UTIL = "bg|text|border(?:-[trblxy])?|ring|divide|outline|decoration|placeholder|fill|stroke|from|via|to|caret|accent";
const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black";
const FAMILIES = "canvas|surface|raised|line|fg|muted|subtle|faint|ghost|inverse|on|scrim|accent|danger|success|warn|caution|perm";

function hits(re: RegExp): string[] {
  return FILES.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, i) => [...line.matchAll(re)].map((m) => `${relative(ROOT, file)}:${i + 1}: ${m[0]}`)),
  );
}

test("no Tailwind palette colour classes in the source", () => {
  const re = new RegExp(`(?<![\\w-])(?:${UTIL})-(?:${PALETTE})(?:-\\d{2,3})?(?:\\/\\d+)?(?![\\w-])`, "g");
  assert.deepEqual(hits(re), [], "use a colour token from globals.css @theme");
});

test("every token class names a token that globals.css defines", () => {
  const re = new RegExp(`(?<![\\w-])(?:${UTIL})-((?:${FAMILIES})(?:-[a-z]+)*)(?:\\/\\d+)?(?![\\w-])`, "g");
  const unknown = hits(re).filter((h) => {
    const name = h.split(": ")[1].replace(new RegExp(`^(?:${UTIL})-`), "").replace(/\/\d+$/, "");
    return !TOKENS.has(name);
  });
  assert.deepEqual(unknown, [], "a class with no token gets no colour");
});

test("the theme defines the core tokens", () => {
  for (const name of ["canvas", "surface", "raised", "line", "fg", "muted", "accent", "accent-fill", "on-accent"]) {
    assert.ok(TOKENS.has(name), name);
  }
});

test("text tokens pass 4.5:1 on the backgrounds they are used on", () => {
  const pairs: [string, string][] = [
    ...["fg-strong", "fg", "fg-soft", "muted", "accent", "accent-hover", "danger", "success", "warn"].flatMap(
      (fg): [string, string][] => [[fg, "canvas"], [fg, "surface"]],
    ),
    ["muted", "raised"],
    ["on-accent", "accent-fill"],
    ["on-inverse", "inverse"],
  ];
  for (const [fg, bg] of pairs) {
    const ratio = contrast(TOKENS.get(fg)!, TOKENS.get(bg)!);
    assert.ok(ratio >= 4.5, `${fg} on ${bg}: ${ratio.toFixed(2)}`);
  }
});

// These three failed before the tokens existed (the tokens keep the old colours). They are
// small text: the comment badge, the unread-comments count and the "Copied" state.
test("badge and copied-state text passes 4.5:1", { todo: "fix in its own PR: it changes how the badges look" }, () => {
  for (const [fg, bg] of [["on-fill", "perm-comment"], ["on-fill", "warn-strong"], ["success-ink", "success-fill"]]) {
    const ratio = contrast(TOKENS.get(fg)!, TOKENS.get(bg)!);
    assert.ok(ratio >= 4.5, `${fg} on ${bg}: ${ratio.toFixed(2)}`);
  }
});

test("muted is the weakest text token that passes 4.5:1, so subtle and faint are not for small text", () => {
  assert.ok(contrast(TOKENS.get("subtle")!, TOKENS.get("canvas")!) < 4.5);
});
