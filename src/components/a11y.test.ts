import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Static checks for the accessibility failures Lighthouse found on the home and
// document pages. They read the component source, like DocumentView.test.ts.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");

const DOCUMENT_PAGE = [
  "src/components/DocumentView.tsx",
  "src/components/DocumentParts.tsx",
  "components/editor/comment-sidebar.tsx",
  "components/ui/link-manager.tsx",
  "components/ui/shortcuts-help.tsx",
];
const HOME_PAGE = ["src/components/Home.tsx", "src/components/RecentSync.tsx"];

test("small text on the home and document pages does not use the subtle or faint tokens", () => {
  // Base text colour only: hover:, disabled: and placeholder- variants are not checked by axe
  // or are lighter-on-hover states.
  const dim = /(?<![\w:-])text-(subtle|faint)(?![\w-])/g;
  for (const file of [...DOCUMENT_PAGE, ...HOME_PAGE]) {
    const lines = read(file).split("\n");
    const hits = lines.flatMap((l, i) => (l.match(dim) ? [`${file}:${i + 1}: ${l.trim()}`] : []));
    assert.deepEqual(hits, [], "fails 4.5:1 on the dark background; use text-muted");
  }
});

test("small text on the content pages does not use the subtle or faint tokens", () => {
  const pages = [
    "about", "agent-rooms", "convert-and-share-markdown", "install-mdshare-plugin", "privacy",
    "share-markdown-with-ai", "docs/index", "404", "r/[id]",
  ].map((p) => `src/pages/${p}.astro`);
  const chrome = ["src/components/SiteHeader.astro", "src/components/SiteFooter.astro", "src/components/PageToc.astro"];
  const dim = /(?<![\w:-])text-(subtle|faint)(?![\w-])/;
  for (const file of [...pages, ...chrome]) {
    const hits = read(file).split("\n").flatMap((l, i) => (dim.test(l) ? [`${file}:${i + 1}: ${l.trim()}`] : []));
    assert.deepEqual(hits, [], "fails 4.5:1 on the dark background; use text-muted");
  }
});

test("hover states stay lighter than the muted base", () => {
  // The base (on the element or inherited from its parent) is muted at the darkest,
  // so a hover of muted or darker would show no change.
  for (const file of [...DOCUMENT_PAGE, ...HOME_PAGE]) {
    assert.doesNotMatch(read(file), /hover:text-(muted|subtle|faint)(?![\w-])/, file);
  }
});

/** Each <button>'s attributes and children. Skips `>` inside {...}, such as `() =>`. */
function buttons(src: string): { attrs: string; body: string }[] {
  const out = [];
  for (let at = src.indexOf("<button"); at !== -1; at = src.indexOf("<button", at + 1)) {
    let i = at + "<button".length;
    for (let depth = 0; i < src.length && !(depth === 0 && src[i] === ">"); i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
    }
    out.push({ attrs: src.slice(at, i), body: src.slice(i + 1, src.indexOf("</button>", i)) });
  }
  return out;
}

test("the button scanner sees past arrow functions", () => {
  const [b] = buttons(`<button onClick={() => go()} title="x"><svg></svg></button>`);
  assert.match(b.attrs, /title="x"/);
  assert.equal(b.body, "<svg></svg>");
});

test("icon-only buttons have an accessible name", () => {
  for (const file of DOCUMENT_PAGE) {
    for (const { attrs, body } of buttons(read(file))) {
      const text = body.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim();
      if (text) continue; // visible text or a JSX expression names it
      assert.match(attrs, /aria-label=|title=/, `${file}: icon-only <button${attrs.slice(0, 80)}...> has no name`);
    }
  }
});

test("the side panel's headings start at h2, so they never skip a level", () => {
  for (const file of DOCUMENT_PAGE) {
    const levels = [...read(file).matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
    if (levels.length) assert.equal(Math.min(...levels), 2, `${file} headings: ${levels.join(",")}`);
  }
});

// Keyboard and screen-reader checks from the December 2026 audit (checklist section 10).

test("toolbar buttons work from the keyboard: the action runs on click, not on mousedown", () => {
  const src = read("components/editor/toolbar.tsx");
  const button = src.slice(src.indexOf("function ToolbarButton"), src.indexOf("function Separator"));
  // mousedown only keeps the editor's selection; Enter and Space fire click, never mousedown
  assert.match(button, /onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/);
  assert.match(button, /onClick=\{onClick\}/);
});

test("toolbar buttons have names and say when a format is on", () => {
  const src = read("components/editor/toolbar.tsx");
  const button = src.slice(src.indexOf("function ToolbarButton"), src.indexOf("function Separator"));
  assert.match(button, /aria-label=\{title\}/, "B, I and {} are not names");
  assert.match(button, /aria-pressed=\{active\}/);
});

test("the toolbar is one Tab stop with arrow keys between its buttons", () => {
  const src = read("components/editor/toolbar.tsx");
  assert.match(src, /role="toolbar"/);
  assert.match(src, /aria-label="Formatting"/);
  assert.match(src, /rovingIndex\(/);
});

test("the editor is a named, multi-line text box", () => {
  const src = read("components/editor/tiptap-editor.tsx");
  assert.match(src, /role: "textbox"/);
  assert.match(src, /"aria-multiline": "true"/);
  assert.match(src, /"aria-label": "Document text"/);
});

test("the keyboard shortcuts dialog is a modal dialog with Escape and focus handling", () => {
  const src = read("components/ui/shortcuts-help.tsx");
  assert.match(src, /role="dialog"/);
  assert.match(src, /aria-modal="true"/);
  assert.match(src, /aria-labelledby=/);
  assert.match(src, /useDialog(<\w+>)?\(/);
});

test("the comments and share links panels take focus and close with Escape", () => {
  const view = read("src/components/DocumentView.tsx");
  assert.match(view, /useDialog(<\w+>)?\(/);
  const header = read("src/components/DocumentParts.tsx");
  assert.equal((header.match(/aria-expanded=/g) ?? []).length, 2, "both panel buttons say if their panel is open");
});

test("the document page has a main landmark", () => {
  assert.match(read("src/components/DocumentView.tsx"), /<main\b/);
});

test("the home page: the file picker is a button, the paste box has a name, the links are a nav", () => {
  const src = read("src/components/Home.tsx");
  const box = src.slice(src.indexOf("{/* Paste or drop */}"), src.indexOf("{/* End of the box */}"));
  assert.match(box, /<button\b[^>]*type="button"[^>]*onClick=\{\(\) => fileInputRef/, "a div with onClick can't be reached with Tab");
  assert.match(box, /<label htmlFor="markdown-input"/);
  // The page links are the shared header's and footer's navs.
  assert.match(read("src/pages/index.astro"), /<ContentPage\b/);
  assert.match(read("src/components/SiteHeader.astro"), /<nav aria-label="Main"/);
});

test("one Copy button style on the site's pages: round and outlined, green once copied", () => {
  const css = read("lib/copy-text.ts");
  assert.match(css, /export const COPY_BUTTON = "[^"]*\brounded-full\b[^"]*\bborder\b/);
  assert.match(css, /export const COPY_OUTLINE = "[^"]*\bborder-muted\b/);
  assert.match(css, /bg-success-fill text-success-ink/, "a green Copied state");
  // the app picker and invite (CopyButton), code blocks (CodeCopy) and the words to say (SayCopy)
  for (const f of ["components/ui/copy-button.tsx", "src/components/CodeCopy.astro", "src/components/SayCopy.astro"]) {
    const src = read(f);
    assert.match(src, /COPY_BUTTON/, f);
    assert.match(src, /copyTone\(state, COPY_OUTLINE\)|copyTone\("idle", COPY_OUTLINE\)/, f);
    assert.doesNotMatch(src, /rounded-(md|lg)\b/, `${f}: another shape`);
  }
  // what each copies and is called stays
  assert.match(read("components/ui/copy-button.tsx"), /aria-label=\{label\}/);
  assert.match(read("src/components/SayCopy.astro"), /aria-label=\{label\}/);
});

test("Copy buttons announce the result to screen readers", () => {
  assert.match(read("components/ui/copy-button.tsx"), /aria-live="polite"/);
});

test("the icon-only More button has an aria-label, and its items have visible names", () => {
  const src = read("components/ui/document-menu.tsx");
  assert.match(src, /aria-label="More"/);
  assert.match(src, />\s*Download markdown\s*</);
  assert.match(src, /\{shareLabelFor\(permission\)\}/, "a visible name that says what is shared");
});

test("the Set name button is at least 24px high", () => {
  const src = read("src/components/DocumentParts.tsx");
  const editor = src.slice(src.indexOf("function DisplayNameEditor"));
  // tap: 24 px for a mouse, 44 px for a finger
  assert.match(editor, /\btap\b/);
});

// Editor and code colours in both modes are checked in src/styles/theme-modes.test.ts.
const CSS = read("src/styles/globals.css");

test("the Image not shown box text passes 4.5:1, dark and light", () => {
  assert.match(CSS, /\.image-missing \{[^}]*color: var\(--ed-quote\)/, "follows the editor theme");
});

test("a commenter's editor is a read-only text box", () => {
  const src = readFileSync(resolve(ROOT, "components/editor/tiptap-editor.tsx"), "utf8");
  assert.match(src, /"aria-readonly": editable \? "false" : "true"/);
});

test("the closed side panel is out of reach (phones keep it in the page, off screen)", () => {
  const src = readFileSync(resolve(ROOT, "src/components/DocumentView.tsx"), "utf8");
  assert.match(src, /role="complementary"[\s\S]{0,200}inert=\{!openPanel\}/);
});

test("the Comments button's name carries the count", () => {
  const src = readFileSync(resolve(ROOT, "src/components/DocumentParts.tsx"), "utf8");
  assert.match(src, /aria-label=\{commentsLabel\(commentCount, unreadCount\)\}/);
});

test("a refused save says why, not 'check your connection'", () => {
  const src = readFileSync(resolve(ROOT, "lib/use-document-sync.ts"), "utf8");
  assert.match(src, /if \(!res\.ok\) \{\s*showStatus\(refusedStatus\(res\.status\)\);/);
});

test("the screen after creating a document: each read-only field is named by its title and described by its caption", () => {
  const src = read("src/components/Home.tsx");
  // one field component, so the share link and the admin link are labelled the same way
  assert.match(src, /<label htmlFor=\{id\} className="[^"]*">\{title\}<\/label>/);
  assert.match(src, /<p id=\{`\$\{id\}-caption`\} className="[^"]*">\{caption\}<\/p>/);
  assert.match(src, /<input\s+id=\{id\}\s+type="text"\s+readOnly\s+aria-describedby=\{`\$\{id\}-caption`\}/);
  assert.match(src, /<CopyField\s+id="share-url"\s+title="Link to share"/);
  assert.match(src, /<CopyField\s+id="admin-url"\s+title="Your admin link"/);
});
