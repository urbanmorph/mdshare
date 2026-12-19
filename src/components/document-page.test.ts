import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The shared document page: one header bar, a reading column, and a "More" menu for
// download, share, theme and About. These tests read the source, like a11y.test.ts.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const VIEW = read("src/components/DocumentView.tsx");
const PARTS = read("src/components/DocumentParts.tsx");
const MENU = "components/ui/document-menu.tsx";

test("one header bar: no View-only bar and no separate phone title bar", () => {
  assert.doesNotMatch(VIEW, /"View only"/, "the badge already says View");
  assert.doesNotMatch(VIEW, /Mobile title bar/);
  assert.doesNotMatch(VIEW, /sm:hidden px-3 py-1\.5 border-b/);
  // The title shows in the header on every screen.
  assert.match(PARTS, /<span className="[^"]*\btruncate\b[^"]*">\{title\}<\/span>/);
  assert.doesNotMatch(PARTS, /<span className="[^"]*hidden sm:inline[^"]*">\{title\}<\/span>/);
});

test("comment-only readers still get the hint, in the status bar", () => {
  assert.match(VIEW, /hint=\{permission === "comment" \? "Select text to comment on it\." : undefined\}/);
  assert.match(PARTS, /\{hint && /);
});

test("the editor and the reader share one prose style, a reading column of about 75 characters", () => {
  const css = read("src/styles/globals.css");
  assert.match(css, /\.doc-prose \{[^}]*max-width: 40rem;[^}]*margin-inline: auto;/);
  // one class, so no rule has to name the editor and the reader twice
  assert.doesNotMatch(css, /\.tiptap [^,{]+, \.prose-viewer/, "a rule lists the editor and the reader separately");
  for (const file of ["components/editor/markdown-viewer.tsx", "src/pages/d/[id].astro", "components/editor/tiptap-editor.tsx", "src/styles/globals.css"]) {
    assert.doesNotMatch(read(file), /prose-viewer/, `${file} still uses the old reader class`);
  }
  assert.match(read("components/editor/markdown-viewer.tsx"), /className="doc-prose"/);
  assert.match(read("src/pages/d/[id].astro"), /class="doc-prose"/);
  // the editor had Tailwind typography classes, but the plugin isn't installed
  assert.match(read("components/editor/tiptap-editor.tsx"), /class: "doc-prose focus:outline-none"/);
});

test("download, share, theme and About are in one More menu", () => {
  assert.ok(!existsSync(resolve(ROOT, "components/ui/download-button.tsx")), "the icon buttons are gone");
  assert.match(PARTS, /<DocumentMenu\b/);
  assert.doesNotMatch(PARTS, /href="\/about"/, "About is a menu item");
  const menu = read(MENU);
  for (const label of ["Download markdown", "About mdshare"]) assert.ok(menu.includes(label), label);
  // Share never hands out the reader's own admin key (lib/share-link.ts decides what is shared).
  assert.match(menu, /shareLinkFor\(window\.location\.href, permission\)/);
  assert.match(menu, /if \(url === null\) onOpenLinks\(\)/);
  assert.doesNotMatch(menu, /url: window\.location\.href|writeText\(window\.location\.href/);
  assert.match(menu, /\{shareLabelFor\(permission\)\}/);
  assert.match(menu, /"Match system"/, "the theme choice (System, Light, Dark)");
});

test("the More menu follows the menu button pattern", () => {
  const menu = read(MENU);
  assert.match(menu, /aria-haspopup="menu"/);
  assert.match(menu, /aria-expanded=\{open\}/);
  assert.match(menu, /aria-label="More"/);
  assert.match(menu, /role="menu"/);
  assert.match(menu, /role="menuitem"/);
  assert.match(menu, /role="menuitemradio"/);
  assert.match(menu, /menuIndex\(/, "arrow keys move between items");
  assert.match(menu, /"Escape"/, "Escape closes it");
  assert.match(menu, /\.focus\(\)/, "focus moves into the menu and back to the button");
  assert.match(menu, /min-h-11/, "44 px items on a phone");
});

test("the presence chip says who else is here; viewers aren't offered Set name", () => {
  assert.match(PARTS, /const here = presenceText\(others\);/);
  assert.doesNotMatch(PARTS, /viewers\.length === 1 \? viewers\[0\]\.name/);
  // Set name shows only where a name is used: comments and edits
  assert.match(PARTS, /\{onChangeName && <DisplayNameEditor/);
  assert.match(VIEW, /onChangeName=\{canComment \? setDisplayName : undefined\}/);
});

test("a document page has no canonical link (it carries the key and is noindex); og:url keeps the address", () => {
  const page = read("src/pages/d/[id].astro");
  assert.doesNotMatch(page, /canonical=\{/);
  assert.match(page, /ogUrl=\{Astro\.url\.href\}/);
  const layout = read("src/layouts/Layout.astro");
  assert.match(layout, /content=\{ogUrl \?\? canonical \?\? siteUrl\}/);
});

test("a document link that opens nothing shows the site's own 404 page, with status 404", () => {
  const page = read("src/pages/d/[id].astro");
  assert.match(page, /env\.ASSETS\.fetch\(new URL\("\/404", Astro\.url\)\)/);
  assert.match(page, /status: 404/);
  assert.doesNotMatch(page, /#0C0C0A|#FF8A3D/, "no second, hand-coloured 404 page");
});

test("QA pass wording: device-neutral prompts, named table tools, labelled controls", () => {
  const sidebar = read("components/editor/comment-sidebar.tsx");
  assert.doesNotMatch(sidebar, /tap to set name|⌘↵/);
  assert.match(sidebar, /matchMedia\("\(pointer: fine\)"\)/, "the post key shows only with a keyboard");
  assert.match(sidebar, /aria-label="Remove the selected text"/);
  const toolbar = read("components/editor/toolbar.tsx");
  for (const label of ["Add column", "Add row", "Delete column", "Delete row", "Delete table"]) assert.ok(toolbar.includes(`>${label}</span>`), label);
  const links = read("components/ui/link-manager.tsx");
  assert.match(links, /aria-label="What the new link can do"/);
  assert.match(links, /Made \{new Date/);
  assert.doesNotMatch(links, /uppercase tracking-wider/, "panel headings come from PanelHeading");
  assert.doesNotMatch(VIEW, /\{openPanel === "comments" \? "Comments" : "Share links"\}\s*<\/h2>/, "the drawer doesn't repeat the panel's title");
});

test("Report this document: last in the More menu, never for the admin link, its dialog loaded only when opened", () => {
  const menu = read(MENU);
  assert.match(menu, /permission !== "admin" &&[\s\S]*Report this document…/);
  assert.ok(menu.indexOf("Report this document…") > menu.indexOf("About mdshare"), "after About");
  assert.match(menu, /lazy\(\(\) => import\("\.\/report-dialog"\)\)/);
  assert.doesNotMatch(menu, /^import .*report-dialog/m);
});

// Days left (spec Part E, piece 0): every reader sees when the document, or this link, stops working.
test("the page passes the link's own expiry to the island, and nothing else of the link", () => {
  const page = read("src/pages/d/[id].astro");
  assert.match(page, /linkExpiresAt = resolved\.linkExpiresAt/);
  assert.match(page, /linkExpiresAt=\{linkExpiresAt\}/);
  assert.doesNotMatch(page, /token_hash|linkId=/);
});

test("days left: worked out from a clock in state, shown in the status bar and the More menu", () => {
  assert.match(VIEW, /expiryNotice\(docExpiresAt, linkExpiresAt, now\)/);
  assert.match(VIEW, /useState\(\(\) => Date\.now\(\)\)/, "now is state, not read during render");
  assert.match(VIEW, /setInterval\(\(\) => setNow\(Date\.now\(\)\)/, "and it moves on while the page stays open");
  assert.match(VIEW, /<StatusBar[^>]*expiry=\{expiry\}/s);
  assert.match(VIEW, /<DocumentHeader[^>]*expiry=\{expiry\}/s);
  assert.match(PARTS, /<DocumentMenu [^>]*expiry=\{expiry\}/);
  // a new expiry set in Share links shows at once
  assert.match(VIEW, /onDocumentExpiryChange=\{setDocExpiresAt\}/);
  assert.match(read("components/ui/link-manager.tsx"), /onDocumentExpiryChange\?\.\(/);
});

test("status bar: the notice sits before the word count, quiet until soon, then accent with a download", () => {
  const bar = PARTS.slice(PARTS.indexOf("export function StatusBar"));
  const notice = bar.indexOf("{expiry && ");
  assert.ok(notice > 0 && notice < bar.indexOf("words</span>"), "before the word count");
  assert.match(bar, /expiry\.soon \? "text-accent" : "text-muted"/);
  assert.match(bar, /\{expiry\.soon && onDownload && \(/);
  // shorter words below sm, by two spans (no script decides): "Link ends in 3 days", "Download"
  assert.match(bar, /<span className="truncate sm:hidden">\{expiry\.short\}<\/span>/);
  assert.match(bar, /<span className="hidden truncate sm:inline">\{expiry\.text\}<\/span>/);
  assert.match(bar, /<span className="sm:hidden">Download<\/span>\s*<span className="hidden sm:inline">Download a copy<\/span>/);
  assert.match(bar, /className="[^"]*\bunderline\b[^"]*text-accent[^"]*"/);
  // on a phone the hint gives way first, then the notice; the download stays whole. The hint takes
  // only space left over (flex-1: no width of its own), so the notice is never cut while it has some.
  assert.match(bar, /\{hint && <span className="min-w-0 flex-1 truncate text-center text-muted">/);
  assert.match(VIEW, /onDownload=\{\(\) => downloadMarkdown\(liveContent, currentTitle\)\}/);
});

test("More menu: Download markdown carries the same notice on a second, smaller line", () => {
  const menu = read(MENU);
  assert.match(menu, /\{expiry && <span className=\{`text-xs \$\{expiry\.soon \? "text-accent" : "text-muted"\}`\}>\{expiry\.text\}<\/span>\}/);
});

test("the document page's chrome takes the new style and keeps its compact header", () => {
  const parts = readFileSync(new URL("./DocumentParts.tsx", import.meta.url), "utf8");
  assert.match(parts, /md<span className="text-accent">share<\/span>/, "the wordmark with its orange half");
  assert.doesNotMatch(parts, /SiteHeader|Start a room/, "no site menu on a document");
  assert.match(readFileSync(new URL("../../lib/button-tones.ts", import.meta.url), "utf8"), /rounded-full border text-sm font-semibold/);
  assert.match(readFileSync(new URL("../../components/editor/comment-sidebar.tsx", import.meta.url), "utf8"), /rounded-2xl border p-4/);
});
