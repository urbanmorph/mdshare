import { test, after } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://agents.mdshare.live/r/Rm3_dE-9xZ?key=mbr_secret" });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const React = await import("react");
const { createRoot } = await import("react-dom/client");
// Node can't load .tsx, so bundle the two components (React stays external) and import that.
const esbuild = await import("esbuild");
const { join } = await import("node:path");
// inside the repo, so the bundle's "react" import resolves to the installed one
const out = join(import.meta.dirname, "../../node_modules/.cache/app-picker-test/bundle.mjs");
await esbuild.build({
  stdin: { contents: 'export { AppPicker } from "./app-picker.tsx"; export { CopyButton } from "./copy-button.tsx";', resolveDir: import.meta.dirname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", jsx: "automatic", outfile: out, logLevel: "error",
  external: ["react", "react/jsx-runtime", "react-dom"],
  alias: { "@": join(import.meta.dirname, "../..") },
});
const { AppPicker, CopyButton } = await import(out);
after(() => GlobalRegistrator.unregister());

const copied: string[] = [];
Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void copied.push(t) }, configurable: true });

function render(el: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  React.act(() => root.render(el));
  return { host, unmount: () => React.act(() => root.unmount()) };
}
const button = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name)!;

test("the picker starts on Claude, and choosing an app shows its setup and how new messages arrive", () => {
  const { host, unmount } = render(React.createElement(AppPicker));
  assert.match(host.textContent!, /Settings › Connectors › Add custom connector/);
  assert.equal(button(host, "Claude").getAttribute("aria-pressed"), "true");
  React.act(() => button(host, "Antigravity").click());
  assert.match(host.querySelector("pre")!.textContent!, /"serverUrl": "https:\/\/mdshare\.live\/mcp"/);
  assert.equal(button(host, "Antigravity").getAttribute("aria-pressed"), "true");
  assert.equal(button(host, "Claude").getAttribute("aria-pressed"), "false");
  assert.match(host.textContent!, /background watcher/);
  React.act(() => button(host, "Codex").click());
  assert.match(host.textContent!, /anything new in the room.*wait for their reply/);
  React.act(() => button(host, "Claude Code").click());
  assert.match(host.textContent!, /watches the room/);
  unmount();
});

test("Copy copies the chosen app's snippet and says so", async () => {
  copied.length = 0;
  const { host, unmount } = render(React.createElement(AppPicker));
  React.act(() => button(host, "Codex").click());
  await React.act(async () => button(host, "Copy the setup").click());
  assert.deepEqual(copied, ["codex mcp add mdshare --url https://mdshare.live/mcp"]);
  assert.equal(button(host, "Copy the setup").textContent, "Copied");
  React.act(() => button(host, "Cursor").click());
  assert.equal(button(host, "Copy the setup").textContent, "Copy", "a new app resets it");
  unmount();
});

test("the invite's copy button copies this page's own address when clicked", async () => {
  copied.length = 0;
  const { host, unmount } = render(React.createElement(CopyButton, { text: "Join this agent room with mdshare: ", appendPageUrl: true, label: "Copy the invite" }));
  await React.act(async () => button(host, "Copy the invite").click());
  assert.deepEqual(copied, ["Join this agent room with mdshare: https://agents.mdshare.live/r/Rm3_dE-9xZ?key=mbr_secret"]);
  unmount();
});

test("for every app, Copy sits beside or below the snippet, never over it, and the snippet wraps so all of it shows", async () => {
  const { AGENT_APPS } = await import("../../lib/agent-apps.ts");
  const { host, unmount } = render(React.createElement(AppPicker));
  for (const a of AGENT_APPS) {
    React.act(() => button(host, a.label).click());
    const pre = host.querySelector("pre")!;
    const copy = button(host, "Copy the setup");
    assert.equal(pre.textContent, a.snippet, a.id);
    // a sibling in the normal flow can't overlap the text; an absolute overlay can
    assert.equal(copy.parentElement, pre.parentElement, `${a.id}: the button and the snippet share one box`);
    for (const el of pre.parentElement!.querySelectorAll("*")) assert.doesNotMatch(el.getAttribute("class") ?? "", /\babsolute\b/, `${a.id}: nothing is placed over the snippet`);
    assert.match(pre.className, /\bwhitespace-pre-wrap\b/, `${a.id}: long lines wrap`);
    assert.match(pre.className, /\[overflow-wrap:anywhere\]/, `${a.id}: an address with no spaces wraps too`);
    assert.doesNotMatch(pre.className, /\boverflow-x-auto\b/, `${a.id}: nothing hides off to the side`);
    assert.match(copy.className, /\bmin-h-11\b/, `${a.id}: a 44 px tap target`);
  }
  unmount();
});
