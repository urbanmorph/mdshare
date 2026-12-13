// The document page's sync hook (lib/use-document-sync.ts): when the key stops opening the
// document (revoked link, deleted or expired document) the page says so and stops polling,
// instead of failing quietly while the user keeps typing.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://mdshare.test/d/abc" });

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) { this.url = url; FakeSocket.all.push(this); }
  send() {}
  close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
  open() { this.readyState = 1; this.onopen?.(); }
}
(globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { useDocumentSync } = await import("./use-document-sync.ts");

after(() => GlobalRegistrator.unregister());

function mount() {
  const seen: { accessEnded: boolean }[] = [];
  function Probe() {
    const r = useDocumentSync({ documentId: "abc", tokenKey: "viw_k", initialContent: "# Hi", initialHash: "h0", usesEditor: false, displayName: "Asha" });
    seen.push(r);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  React.act(() => root.render(React.createElement(Probe)));
  return { root, seen };
}

for (const status of [404, 410]) {
  test(`a poll answering ${status} ends access: shown, and no more polling`, async () => {
    FakeSocket.all = [];
    const calls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ error: "gone" }), { status });
    }) as typeof fetch;
    const { root, seen } = mount();
    await React.act(() => new Promise((r) => setTimeout(r, 50)));
    assert.equal(seen.at(-1)!.accessEnded, true);
    const polls = calls.filter((u) => u.includes("/poll")).length;
    assert.equal(polls, 1);
    React.act(() => root.unmount());
  });
}

test("the live socket closing with 4001 ends access too", async () => {
  FakeSocket.all = [];
  globalThis.fetch = (async () => new Response(JSON.stringify({ viewers: [], comments: [] }), { status: 200 })) as typeof fetch;
  const { root, seen } = mount();
  await React.act(() => new Promise((r) => setTimeout(r, 20)));
  assert.equal(seen.at(-1)!.accessEnded, false, "a normal poll leaves access alone");
  React.act(() => FakeSocket.all[0].open());
  React.act(() => FakeSocket.all[0].close(4001));
  assert.equal(seen.at(-1)!.accessEnded, true);
  React.act(() => root.unmount());
});
