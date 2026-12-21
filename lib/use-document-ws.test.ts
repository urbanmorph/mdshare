import { test, after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://mdshare.test/d/abc" });

// A WebSocket that records what the hook does with it.
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) { this.url = url; FakeSocket.all.push(this); }
  send(s: string) { this.sent.push(s); }
  close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
  open() { this.readyState = 1; this.onopen?.(); }
}
(globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
// React's act() needs this flag outside a test framework that sets it.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { useDocumentWS } = await import("./use-document-ws.ts");

after(() => GlobalRegistrator.unregister());

/** Node's mock timers: the hook's reconnect, heartbeat and pong timers run only when a test moves time on. */
function mockTime(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  return (ms: number) => React.act(() => t.mock.timers.tick(ms));
}

function mount(onUpdate: (c: string, h: string) => void) {
  const seen: { status: string; reconnects: number }[] = [];
  function Probe() {
    const r = useDocumentWS({ documentId: "abc", tokenKey: "k&y", onContentUpdate: onUpdate });
    seen.push(r);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  React.act(() => root.render(React.createElement(Probe)));
  return { root, seen };
}

test("connects with an escaped key, delivers updates, and stops for good on unmount", (t) => {
  const wait = mockTime(t);
  FakeSocket.all = [];
  const updates: string[] = [];
  const { root, seen } = mount((c) => updates.push(c));
  assert.equal(FakeSocket.all.length, 1);
  const ws = FakeSocket.all[0];
  assert.equal(ws.url, "wss://mdshare.test/api/ws/abc?key=k%26y");
  React.act(() => ws.open());
  assert.equal(seen.at(-1)!.status, "live");
  React.act(() => ws.onmessage!({ data: JSON.stringify({ type: "update", content: "new", content_hash: "h" }) }));
  assert.deepEqual(updates, ["new"]);

  React.act(() => root.unmount());
  wait(60_000); // the longest reconnect delay
  assert.equal(FakeSocket.all.length, 1, "unmount must not schedule a reconnect");
});

test("a drop reconnects and counts the reconnect; the client never sends content", (t) => {
  const wait = mockTime(t);
  FakeSocket.all = [];
  const { root, seen } = mount(() => {});
  React.act(() => FakeSocket.all[0].open());
  React.act(() => FakeSocket.all[0].close());
  assert.equal(seen.at(-1)!.status, "reconnecting");
  wait(3000);
  assert.equal(FakeSocket.all.length, 2);
  React.act(() => FakeSocket.all[1].open());
  assert.equal(seen.at(-1)!.reconnects, 1);
  for (const ws of FakeSocket.all) for (const s of ws.sent) assert.notEqual(JSON.parse(s).type, "update");
  React.act(() => root.unmount());
});

test("closed by the server because access ended (4001): no reconnect, status 'ended'", (t) => {
  const wait = mockTime(t);
  FakeSocket.all = [];
  const { root, seen } = mount(() => {});
  React.act(() => FakeSocket.all[0].open());
  React.act(() => FakeSocket.all[0].close(4001)); // link revoked or document deleted
  assert.equal(seen.at(-1)!.status, "ended");
  wait(60_000); // the longest reconnect delay
  assert.equal(FakeSocket.all.length, 1, "no reconnect attempts after access ended");
  React.act(() => root.unmount());
});

test("repeated failures back off (3 s, then longer), and a good connection resets it", (t) => {
  const wait = mockTime(t);
  FakeSocket.all = [];
  const { root } = mount(() => {});
  React.act(() => FakeSocket.all[0].close()); // never opened: the server is down
  wait(3000);
  assert.equal(FakeSocket.all.length, 2, "first retry after 3 s");
  React.act(() => FakeSocket.all[1].close()); // fails again
  wait(3000);
  assert.equal(FakeSocket.all.length, 2, "the second retry waits longer than 3 s");
  wait(3000);
  assert.equal(FakeSocket.all.length, 3, "and comes at 6 s");
  React.act(() => FakeSocket.all[2].open());
  React.act(() => FakeSocket.all[2].close()); // accepted, then dropped at once: still failing
  wait(3000);
  assert.equal(FakeSocket.all.length, 3, "opening alone doesn't reset the backoff");
  wait(9000);
  assert.equal(FakeSocket.all.length, 4, "it kept growing (12 s)");
  const good = FakeSocket.all[3];
  React.act(() => good.open());
  assert.ok(good.sent.some((m) => JSON.parse(m).type === "ping"), "a ping right away, to see the server answer");
  React.act(() => good.onmessage?.({ data: JSON.stringify({ type: "pong" }) }));
  React.act(() => good.close()); // a drop after a connection the server answered on
  wait(3000);
  assert.equal(FakeSocket.all.length, 5, "back to 3 s after a good connection");
  React.act(() => root.unmount());
});
