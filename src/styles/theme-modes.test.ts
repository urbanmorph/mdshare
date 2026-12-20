import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STYLESHEET, contrast, declarations, themeTokens } from "../../lib/test-theme-tokens.ts";

// The orange theme in two modes: dark (the @theme values) and light ([data-mode="light"]). A
// script in <head> picks the mode from the saved choice or the system setting.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const CSS = STYLESHEET();
const DARK = themeTokens(CSS);
const LIGHT = new Map([...DARK, ...declarations(CSS, '[data-mode="light"]', "color-")]);
const MODES = [["dark", DARK], ["light", LIGHT]] as const;

test("dark is orange, and every token has a light value", () => {
  assert.equal(DARK.get("canvas"), "#0C0C0A");
  assert.equal(DARK.get("accent-fill"), "#FF8A3D");
  assert.equal(LIGHT.get("canvas"), "#F6F5EF");
  const light = declarations(CSS, '[data-mode="light"]', "color-");
  const missing = [...DARK.keys()].filter((k) => k !== "scrim" && !light.has(k));
  assert.deepEqual(missing, []);
});

test("text tokens pass 4.5:1 on their backgrounds, in both modes", () => {
  const pairs: [string, string][] = [
    ...["fg-strong", "fg", "fg-soft", "muted", "accent", "accent-hover", "danger", "success", "warn", "warn-strong"].flatMap(
      (fg): [string, string][] => [[fg, "canvas"], [fg, "surface"]],
    ),
    ["muted", "raised"], ["fg", "raised"], ["accent-hover", "raised"],
    ["on-accent", "accent-fill"], ["on-accent", "accent-fill-hover"], ["on-inverse", "inverse"],
    ["accent-ink", "accent-tint"], ["accent-soft", "accent-tint"],
    // the Badge tones (components/ui/badge.tsx) and the Copied state
    ["accent", "accent-tint"], ["accent", "raised"], ["muted", "surface"],
    ["on-inverse", "warn-strong"], ["success-ink", "success-fill"], ["success-soft", "success-line"],
    ["warn-ink", "warn-tint"], ["danger-soft", "danger-tint-strong"],
  ];
  for (const [mode, t] of MODES) {
    for (const [fg, bg] of pairs) {
      const ratio = contrast(t.get(fg)!, t.get(bg)!);
      assert.ok(ratio >= 4.5, `${mode}: ${fg} on ${bg}: ${ratio.toFixed(2)}`);
    }
  }
});

// The keyboard focus ring: the same orange ring on every control, the native ones too (a disclosure's
// summary, the rooms page's video, whose own controls sit inside it).
test("one focus ring for every control, summary and video included", () => {
  const rule = CSS.match(/((?:[\w[\]="-]+:focus-visible,\s*)*[\w[\]="-]+:focus-visible)\s*\{([^}]*)\}/);
  assert.ok(rule, "the :focus-visible rule");
  const selectors = rule![1].split(",").map((s) => s.trim().replace(":focus-visible", ""));
  for (const el of ["a", "button", '[role="button"]', "input", "textarea", "select", "summary", "video"]) assert.ok(selectors.includes(el), el);
  assert.match(rule![2], /outline: 2px solid var\(--color-accent-line\) !important;/);
  // the clip keeps its own corners when focused (an unlayered border-radius would beat rounded-[20px])
  assert.doesNotMatch(CSS, /(summary|video):focus-visible[^{]*\{[^}]*border-radius/);
});

test("editor colours pass 4.5:1 in both modes", () => {
  const ed = (sel: string) => declarations(CSS, sel, "ed-");
  const dark = new Map([...ed(".editor-area"), ["bg", DARK.get("canvas")!]]);
  const light = new Map([...ed(".editor-area"), ...ed('[data-mode="light"] .editor-area'), ["bg", LIGHT.get("canvas")!]]);
  for (const [mode, t] of [["dark", dark], ["light", light]] as const) {
    for (const [fg, bg] of [["text", "bg"], ["quote", "bg"], ["link", "bg"], ["code-text", "code-bg"], ["pre-text", "pre-bg"], ["td-text", "bg"]]) {
      const ratio = contrast(t.get(fg)!, t.get(bg)!);
      assert.ok(ratio >= 4.5, `${mode}: ${fg} ${t.get(fg)} on ${bg} ${t.get(bg)}: ${ratio.toFixed(2)}`);
    }
  }
});

test("code highlighting passes 4.5:1 on the code background, in both modes", () => {
  const preBg = {
    dark: declarations(CSS, ".editor-area", "ed-").get("pre-bg")!,
    light: declarations(CSS, '[data-mode="light"] .editor-area', "ed-").get("pre-bg")!,
  };
  const exp = (h: string) => (h.length === 4 ? "#" + [...h.slice(1)].map((c) => c + c).join("") : h);
  const rules = [...CSS.matchAll(/^(\[data-mode="light"\] )?(\.hljs-[^{]*)\{[^}]*?\bcolor:\s*(#[0-9a-f]{3,6})/gim)];
  assert.ok(rules.filter((m) => m[1]).length >= 16 && rules.filter((m) => !m[1]).length >= 16);
  for (const m of rules) {
    const mode = m[1] ? "light" : "dark";
    const ratio = contrast(exp(m[3]), preBg[mode]);
    assert.ok(ratio >= 4.5, `${mode} ${m[2].trim()}: ${ratio.toFixed(2)}`);
  }
});

test("the old switches are gone: no orange toggle, no editor-only light class, no fixed dark class", () => {
  assert.doesNotMatch(CSS, /data-theme|editor-light/);
  for (const f of ["src/components/DocumentView.tsx", "src/components/DocumentParts.tsx", "components/ui/document-menu.tsx", "src/layouts/Layout.astro"]) {
    assert.doesNotMatch(read(f), /editor-light|lightMode|data-theme|mdshare-theme"\)\s*===/, f);
  }
  assert.doesNotMatch(read("src/layouts/Layout.astro"), /class="[^"]*\bdark\b/);
});

test("native controls and scrollbars follow the mode (the dark rule comes first)", () => {
  const dark = CSS.indexOf(":root { color-scheme: dark; }");
  const light = CSS.indexOf('[data-mode="light"] {\n  color-scheme: light;');
  assert.ok(dark >= 0 && light > dark, "same specificity: the later rule wins");
});

test("the browser bar colour follows the system mode", () => {
  const layout = read("src/layouts/Layout.astro");
  assert.match(layout, /<meta name="theme-color" content="#0C0C0A" media="\(prefers-color-scheme: dark\)"/);
  assert.match(layout, /<meta name="theme-color" content="#F6F5EF" media="\(prefers-color-scheme: light\)"/);
});

// Runs the <head> script with a fake browser: storage, the system setting and <html>.
function runModeScript({ stored = {} as Record<string, string>, systemLight = false, storageThrows = false } = {}) {
  const layout = read("src/layouts/Layout.astro");
  const start = layout.indexOf("<script is:inline>") + "<script is:inline>".length;
  const code = layout.slice(start, layout.indexOf("</script>", start));
  const store = new Map(Object.entries(stored));
  const localStorage = {
    getItem: (k: string) => { if (storageThrows) throw new Error("blocked"); return store.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (storageThrows) throw new Error("blocked"); store.set(k, v); },
    removeItem: (k: string) => { if (storageThrows) throw new Error("blocked"); store.delete(k); },
  };
  const listeners: (() => void)[] = [];
  const media = { matches: systemLight, addEventListener: (_: string, f: () => void) => listeners.push(f) };
  const html = { dataset: {} as Record<string, string> };
  const events: string[] = [];
  const win: Record<string, unknown> = { dispatchEvent: (e: { type: string }) => events.push(e.type) };
  new Function("window", "document", "localStorage", "matchMedia", "Event", code)(
    win, { documentElement: html }, localStorage, () => media, class { type: string; constructor(type: string) { this.type = type; } },
  );
  const api = win.mdshareMode as { get(): string; set(c: string): void };
  const systemChanges = (light: boolean) => { media.matches = light; listeners.forEach((f) => f()); };
  return { html, store, api, events, systemChanges };
}

test("mode script: with no choice, the page follows the system setting, also when it changes", () => {
  assert.equal(runModeScript().html.dataset.mode, "dark");
  const r = runModeScript({ systemLight: true });
  assert.equal(r.html.dataset.mode, "light");
  assert.equal(r.api.get(), "system");
  r.systemChanges(false);
  assert.equal(r.html.dataset.mode, "dark");
});

test("mode script: a saved choice wins over the system, and System forgets it", () => {
  const r = runModeScript({ stored: { "mdshare-mode": "light" }, systemLight: false });
  assert.equal(r.html.dataset.mode, "light");
  r.systemChanges(false);
  assert.equal(r.html.dataset.mode, "light", "a saved choice ignores system changes");
  r.api.set("dark");
  assert.equal(r.html.dataset.mode, "dark");
  assert.equal(r.store.get("mdshare-mode"), "dark");
  assert.ok(r.events.includes("mdshare-mode"), "the menu hears about the change");
  r.api.set("system");
  assert.equal(r.store.has("mdshare-mode"), false);
  assert.equal(r.html.dataset.mode, "dark");
});

test("mode script: someone who chose the light editor keeps light; the old keys are cleared", () => {
  const r = runModeScript({ stored: { editorLight: "true", "mdshare-theme": "orange" } });
  assert.equal(r.html.dataset.mode, "light");
  assert.equal(r.store.get("mdshare-mode"), "light");
  assert.equal(r.store.has("editorLight"), false);
  assert.equal(r.store.has("mdshare-theme"), false);
});

test("mode script: blocked storage still gives the system mode", () => {
  assert.equal(runModeScript({ storageThrows: true, systemLight: true }).html.dataset.mode, "light");
});

test("the More menu offers System, Light and Dark as one choice", () => {
  const menu = read("components/ui/document-menu.tsx");
  assert.match(menu, /role="menuitemradio"/);
  assert.match(menu, /aria-checked=\{choice === value\}/);
  for (const label of ["Match system", "Light", "Dark"]) assert.ok(menu.includes(`"${label}"`), label);
  assert.match(menu, /\[role\^="menuitem"\]/, "arrow keys reach the radio items too");
});

test("a bad document link gets the site's 404 page, so the theme and the saved mode apply", () => {
  const page = read("src/pages/d/[id].astro");
  assert.doesNotMatch(page, /<style>/, "no hand-coloured page of its own");
  assert.match(page, /ASSETS\.fetch\(new URL\("\/404"/);
});
