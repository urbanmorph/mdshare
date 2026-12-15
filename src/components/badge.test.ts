import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// One Badge component (components/ui/badge.tsx) for every badge: the permission badges (more orange
// = more power: admin solid, edit tint, comment outline, view neutral), the comment count and
// "Resolved". Its tones use the colour tokens; theme-modes.test.ts checks their contrast.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");
const BADGE = read("components/ui/badge.tsx");

test("the tones are built from the colour tokens", () => {
  const tones: Record<string, RegExp> = {
    solid: /solid: "bg-accent-fill text-on-accent border-accent-fill"/,
    tint: /tint: "bg-accent-tint text-accent border-accent-tint-line"/,
    outline: /outline: "bg-transparent text-accent border-accent-tint-line"/,
    neutral: /neutral: "bg-transparent text-muted border-line"/,
    success: /success: "bg-transparent text-success border-success-line"/,
    warn: /warn: "bg-warn-strong text-on-inverse border-warn-strong"/,
    inverse: /inverse: "bg-inverse text-on-inverse border-inverse"/,
  };
  for (const [name, re] of Object.entries(tones)) assert.match(BADGE, re, name);
});

test("permissions map to the orange scale: more orange, more power", () => {
  assert.match(BADGE, /admin: "solid",\s*edit: "tint",\s*comment: "outline",\s*view: "neutral"/);
});

test("every badge in the interface is the component", () => {
  for (const f of ["src/components/DocumentParts.tsx", "src/components/Home.tsx", "components/ui/link-manager.tsx"]) {
    assert.match(read(f), /<PermissionBadge\b/, f);
  }
  assert.match(read("src/components/DocumentParts.tsx"), /<Badge\s+shape="count"/, "the comment count");
  assert.match(read("components/editor/comment-sidebar.tsx"), /<Badge tone="success"[^>]*>\s*Resolved/, "Resolved");
});

test("no other permission colours remain", () => {
  assert.ok(!existsSync(resolve(ROOT, "lib/permission-style.ts")), "permission-style.ts is replaced by the component");
  assert.doesNotMatch(read("src/components/DocumentParts.tsx"), /BADGE_COLORS/);
  assert.doesNotMatch(read("src/styles/globals.css"), /--color-perm-/);
});

test("the online name is normal text; only its dot is green", () => {
  const parts = read("src/components/DocumentParts.tsx");
  assert.doesNotMatch(parts, /text-\[11px\] text-success shrink-0/);
  assert.match(parts, /rounded-full bg-success animate-pulse/);
});
