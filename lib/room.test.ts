import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Room, RoomError, ROOM, ROOM_STATS, CLIENTS, parseCreate, parseDocLink, roomUrl, roomInvite, clientOf, callerOf, sendSummary, roomSummary } from "./room.ts";
import { sqlite } from "./test-room-sql.ts";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);

function room(members = ["Sathya", "Ravi"], ttlMs = ROOM.ttlDefaultMs) {
  const r = new Room(sqlite());
  r.create("room1", members.map((label, i) => ({ label, keyHash: `h${i}` })), ttlMs, T0);
  return r;
}

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof RoomError);
    return e;
  }
  assert.fail("expected a RoomError");
};

test("a member is found by key hash; an unknown key is not", () => {
  const r = room();
  assert.deepEqual(r.member("h1"), { idx: 1, label: "Ravi" });
  assert.equal(r.member("nope"), null);
});

test("an unknown room has no tables until it is created", () => {
  const r = new Room(sqlite());
  assert.equal(r.exists(), false);
  r.create("room1", [{ label: "A", keyHash: "a" }, { label: "B", keyHash: "b" }], H, T0);
  assert.equal(r.exists(), true);
});

test("a room is created once", () => {
  const r = room();
  assert.equal(errorOf(() => r.create("room1", [{ label: "A", keyHash: "x" }, { label: "B", keyHash: "y" }], H, T0)).status, 409);
});

test("a message reaches the other member, marked with its sender, oldest first", () => {
  const r = room(["Sathya", "Ravi", "Asha"]);
  const s = r.member("h0")!;
  r.send(s, "first", undefined, T0);
  r.send(s, "second", ["ravi"], T0 + 1000);
  const got = r.receive(r.member("h1")!, 0, T0 + 2000);
  assert.deepEqual(got.messages.map((m) => [m.from, m.text]), [["Sathya", "first"], ["Sathya", "second"]]);
  assert.equal(got.cursor, got.messages[1].seq);
  // Asha only gets the message sent to everyone
  assert.deepEqual(r.receive(r.member("h2")!, 0, T0 + 2000).messages.map((m) => m.text), ["first"]);
  // the sender doesn't get its own messages back
  assert.deepEqual(r.receive(s, 0, T0 + 2000).messages, []);
});

test("messages come back until confirmed with since, then are deleted once every recipient confirmed", () => {
  const r = room(["Sathya", "Ravi", "Asha"]);
  const [s, ravi, asha] = ["h0", "h1", "h2"].map((h) => r.member(h)!);
  const { seq } = r.send(s, "hello", undefined, T0);
  assert.equal(r.receive(ravi, 0, T0).messages.length, 1);
  assert.equal(r.receive(ravi, 0, T0).messages.length, 1, "not confirmed yet: delivered again");
  assert.equal(r.receive(ravi, seq, T0).messages.length, 0, "confirmed");
  assert.equal(r.pendingCount(), 1, "Asha hasn't confirmed");
  r.receive(asha, 0, T0); // she can confirm only what she was handed
  r.receive(asha, seq, T0);
  assert.equal(r.pendingCount(), 0, "kept only until everyone confirmed");
});

test("a member confirms only what it was handed: a guessed since leaves the rest waiting", () => {
  // a real report (17 Dec 2026): messages that arrived while an agent was busy went missing. Its next
  // receive passed the seq of its own reply as since, which confirmed them before it had seen them.
  const r = room(["Asha", "Ravi"]);
  const [asha, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  const first = r.receive(ravi, 0, T0);
  const m1 = r.send(asha, "arrived while Ravi's agent was busy", undefined, T0 + 1000).seq;
  const own = r.send(ravi, "Ravi's reply", undefined, T0 + 2000).seq;
  r.takeStats();
  const got = r.receive(ravi, own, T0 + 3000);
  assert.deepEqual(got.messages.map((m) => m.seq), [m1], "still waiting, so it comes back");
  assert.equal(r.takeStats().room_messages_confirmed ?? 0, 0, "nothing was confirmed unseen");
  assert.match(got.since_note ?? "", new RegExp(`since=${own} is past the last cursor you were given \\(${first.cursor}\\)`));
  assert.equal(r.receive(ravi, got.cursor, T0 + 4000).messages.length, 0, "the cursor it was given confirms it");
  assert.equal(r.receive(ravi, got.cursor, T0 + 5000).since_note, undefined, "no note for a cursor it was given");
});

test("before anything is handed out, since confirms nothing; a message pushed live counts as handed out", () => {
  const r = room(["Asha", "Ravi"]);
  const [asha, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  const { seq } = r.send(asha, "hello", undefined, T0);
  // a member from before this rule (or one that never checked in) gets its messages again once
  assert.equal(r.receive(ravi, seq, T0).messages.length, 1);
  const r2 = room(["Asha", "Ravi"]);
  const [a2, v2] = ["h0", "h1"].map((h) => r2.member(h)!);
  const s2 = r2.send(a2, "pushed to Ravi's live connection", undefined, T0).seq;
  r2.handedOut(v2.idx, s2);
  r2.confirmHanded(v2, s2, T0);
  assert.equal(r2.pendingCount(), 0, "its ack confirms it");
  const s3 = r2.send(a2, "not pushed yet", undefined, T0).seq;
  r2.confirmHanded(v2, s3, T0);
  assert.equal(r2.pendingCount(), 1, "an ack past what was pushed confirms nothing more");
});

test("with more than one batch waiting, the cursor never passes a message not yet handed out", () => {
  // an expiry notice for one of the member's own messages can have a higher seq than messages still in the next batch
  const r = room(["Asha", "Ravi"], 2 * H);
  const [asha, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  for (let i = 0; i < ROOM.receiveBatch + 5; i++) r.send(asha, `m${i}`, ["Ravi"], T0 + H, true);
  const mine = r.send(ravi, "Asha never reads this", ["Asha"], T0).seq;
  r.expire(T0 + 2 * H + 1);
  const first = r.receive(ravi, 0, T0 + 2 * H + 2);
  assert.equal(first.has_more, true);
  assert.deepEqual(first.expired.map((n) => n.seq), [mine]);
  assert.equal(first.cursor, first.messages.at(-1)!.seq, "not the notice's higher seq");
  const rest = r.receive(ravi, first.cursor, T0 + 2 * H + 3);
  assert.equal(rest.messages.length, 5, "the second batch is all there");
  assert.equal(rest.cursor, mine, "the notice is confirmed with the last batch");
});

test("send checks text, recipients and the waiting cap", () => {
  const r = room(["Sathya", "Ravi"]);
  const s = r.member("h0")!;
  assert.equal(errorOf(() => r.send(s, "  ", undefined, T0)).status, 400);
  assert.equal(errorOf(() => r.send(s, "x".repeat(ROOM.textMaxBytes + 1), undefined, T0)).status, 413);
  assert.equal(errorOf(() => r.send(s, "hi", ["Nobody"], T0)).status, 400);
  assert.equal(errorOf(() => r.send(s, "hi", ["Sathya"], T0)).status, 400, "not to yourself");
  for (let i = 0; i < ROOM.maxPending; i++) r.send(s, `m${i}`, undefined, T0, true);
  assert.equal(errorOf(() => r.send(s, "one too many", undefined, T0, true)).status, 429);
});

test("receive hands out at most one batch and says there is more", () => {
  const r = room();
  const s = r.member("h0")!;
  for (let i = 0; i < ROOM.receiveBatch + 5; i++) r.send(s, `m${i}`, undefined, T0, true);
  const first = r.receive(r.member("h1")!, 0, T0);
  assert.equal(first.messages.length, ROOM.receiveBatch);
  assert.equal(first.has_more, true);
  const rest = r.receive(r.member("h1")!, first.cursor, T0);
  assert.equal(rest.messages.length, 5);
  assert.equal(rest.has_more, false);
});

test("an unread message expires after the lifetime and its sender is told once confirmed", () => {
  const r = room(["Sathya", "Ravi"], 2 * H);
  const s = r.member("h0")!;
  const { seq } = r.send(s, "anyone?", undefined, T0);
  r.sweep(T0 + 2 * H + 1);
  assert.equal(r.pendingCount(), 0);
  const told = r.receive(s, 0, T0 + 2 * H + 2);
  assert.deepEqual(told.expired, [{ seq, unread_by: ["Ravi"] }]);
  assert.equal(r.receive(s, 0, T0 + 2 * H + 3).expired.length, 1, "until confirmed");
  assert.equal(r.receive(s, told.cursor, T0 + 2 * H + 4).expired.length, 0);
  assert.deepEqual(r.receive(r.member("h1")!, 0, T0 + 2 * H + 5).messages, [], "Ravi never gets it");
});

test("members are live, async or away by when they last checked in", () => {
  const r = room(["Sathya", "Ravi", "Asha"], 24 * H);
  r.receive(r.member("h1")!, 0, T0);
  const st = r.status(r.member("h0")!, T0 + 60_000).members;
  assert.deepEqual(st.map((m) => [m.label, m.state, m.you ?? false]), [
    ["Sathya", "live", true],
    ["Ravi", "live", false],
    ["Asha", "async", false],
  ]);
  assert.equal(st[2].last_seen, null);
  const later = r.status(r.member("h0")!, T0 + 25 * H).members;
  assert.equal(later[1].state, "away");
  assert.equal(later[1].last_seen, new Date(T0).toISOString());
});

test("a room nobody else checks for a whole lifetime refuses new messages", () => {
  const r = room(["Sathya", "Ravi"], 2 * H);
  const s = r.member("h0")!;
  r.send(s, "ok while new", undefined, T0 + H);
  assert.equal(errorOf(() => r.send(s, "too late", undefined, T0 + 3 * H)).status, 409);
  r.receive(r.member("h1")!, 0, T0 + 3 * H);
  assert.equal(r.send(s, "Ravi is back", undefined, T0 + 3 * H + 1).seq > 0, true);
});

test("sweep says when to wake next, and deletes the room a grace period after it went quiet", () => {
  const r = room(["Sathya", "Ravi"], 2 * H);
  r.send(r.member("h0")!, "hi", undefined, T0);
  r.takeStats(); // usage counts are due sooner; see the stats test
  assert.deepEqual(r.sweep(T0), { deleteAll: false, nextAt: T0 + 2 * H, expiredFor: [] });
  r.sweep(T0 + 2 * H + 1);
  r.takeStats();
  assert.deepEqual(r.sweep(T0 + 2 * H + 2), { deleteAll: false, nextAt: T0 + 2 * H + ROOM.graceMs, expiredFor: [] });
  assert.deepEqual(r.sweep(T0 + 2 * H + ROOM.graceMs + 1), { deleteAll: true, nextAt: null, expiredFor: [] });
});

test("message sequence numbers never repeat, even after deletions", () => {
  const r = room();
  const s = r.member("h0")!;
  const a = r.send(s, "a", undefined, T0).seq;
  r.receive(r.member("h1")!, a, T0);
  assert.ok(r.send(s, "b", undefined, T0).seq > a);
});

test("parseCreate checks members and lifetime", () => {
  assert.deepEqual(parseCreate({ members: [" Sathya ", "Ravi"] }), { labels: ["Sathya", "Ravi"], ttlMs: ROOM.ttlDefaultMs, docUrl: null });
  assert.deepEqual(parseCreate({ members: ["A", "B"], message_ttl_hours: 48 }), { labels: ["A", "B"], ttlMs: 48 * H, docUrl: null });
  for (const bad of [
    {},
    { members: ["solo"] },
    { members: Array.from({ length: ROOM.maxMembers + 1 }, (_, i) => `m${i}`) },
    { members: ["Ravi", "ravi"] },
    { members: ["A", ""] },
    { members: ["A", "x".repeat(ROOM.labelMax + 1)] },
    { members: ["A", "B"], message_ttl_hours: 0.5 },
    { members: ["A", "B"], message_ttl_hours: 24 * 8 },
    { members: ["A", "B"], doc_url: "https://mdshare.live/d/abcdef?key=adm_0123456789abcdefXYZ" },
  ]) {
    assert.ok("error" in parseCreate(bad), JSON.stringify(bad));
  }
});

test("a member's link and invite", () => {
  const url = roomUrl("abc123XYZ0", "mbr_k");
  assert.equal(url, "https://agents.mdshare.live/r/abc123XYZ0?key=mbr_k");
  const invite = roomInvite("Ravi", "Sathya", url);
  assert.ok(invite.includes(url));
  assert.ok(invite.startsWith("Ravi, Sathya invited your AI agent"));
  for (const client of ["Claude", "ChatGPT", "Codex", "Antigravity"]) assert.ok(invite.includes(client), client);
  assert.ok(invite.includes("https://mdshare.live/mcp"));
  // the link itself, opened in a browser, shows each app's exact setup (no vague one-liners here)
  assert.match(invite, /open your link in a browser/i);
  assert.match(invite, /one link, one agent/i);
  assert.match(invite, /ask it to join the room with mdshare/i);
  assert.doesNotMatch(invite, /add an MCP server with that URL/);
});

const DOC = "https://mdshare.live/d/abcdef1234?key=cmt_0123456789abcdefXYZ";

test("the host adds and removes members; nobody else can", () => {
  const r = room(["Sathya", "Ravi"]);
  const [host, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  assert.equal(errorOf(() => r.addMember(ravi, "Asha", "h2", T0)).status, 403);
  assert.deepEqual(r.addMember(host, " Asha ", "h2", T0), { idx: 2, label: "Asha" });
  assert.equal(errorOf(() => r.addMember(host, "asha", "h3", T0)).status, 409, "names stay unique");
  assert.equal(errorOf(() => r.removeMember(ravi, "Asha", T0)).status, 403);
  assert.equal(errorOf(() => r.removeMember(host, "Sathya", T0)).status, 400, "not yourself");
  assert.equal(errorOf(() => r.removeMember(host, "Nobody", T0)).status, 400);
  for (let i = 3; i <= ROOM.maxMembers - 1; i++) r.addMember(host, `m${i}`, `h${i}`, T0);
  assert.equal(errorOf(() => r.addMember(host, "one too many", "hx", T0)).status, 409);
});

test("removing a member stops their link, drops what only they were sent, keeps what they sent", () => {
  const r = room(["Sathya", "Ravi", "Asha"]);
  const [host, ravi, asha] = ["h0", "h1", "h2"].map((h) => r.member(h)!);
  r.send(host, "only for Ravi", ["Ravi"], T0);
  r.send(host, "for both", undefined, T0);
  r.send(ravi, "from Ravi", ["Asha"], T0);
  r.removeMember(host, "ravi", T0);
  assert.equal(r.member("h1"), null, "link stops working");
  assert.equal(r.pendingCount(), 2, "the message only for Ravi is gone");
  assert.deepEqual(r.receive(asha, 0, T0).messages.map((m) => [m.from, m.text]), [["Sathya", "for both"], ["Ravi", "from Ravi"]]);
  r.addMember(host, "Ravi", "h1-new", T0);
  assert.deepEqual(r.member("h1-new"), { idx: 3, label: "Ravi" }, "re-added with a new link");
});

test("only the host can close the room", () => {
  const r = room();
  assert.equal(errorOf(() => r.close(r.member("h1")!)).status, 403);
  r.close(r.member("h0")!);
});

test("the room's document: host sets it, everyone sees it, admin links are refused", () => {
  const r = room();
  const [host, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  assert.equal(r.receive(ravi, 0, T0).doc_url, null);
  r.setDoc(host, DOC, T0);
  assert.equal(r.receive(ravi, 0, T0).doc_url, DOC);
  assert.equal(r.status(ravi, T0).doc_url, DOC);
  assert.equal(errorOf(() => r.setDoc(ravi, null, T0)).status, 403);
  r.setDoc(host, null, T0);
  assert.equal(r.status(ravi, T0).doc_url, null);
  assert.deepEqual(parseDocLink(` ${DOC} `), { id: "abcdef1234", key: "cmt_0123456789abcdefXYZ", url: DOC });
  assert.match((parseDocLink(DOC.replace("cmt_", "adm_")) as { error: string }).error, /admin link/);
  assert.ok("error" in parseDocLink("https://evil.example/d/abcdef1234?key=cmt_0123456789abcdefXYZ"));
  assert.ok("error" in parseDocLink(42));
});

test("hop limit: agents alone get a run of messages, then a person must step in", () => {
  const r = room();
  const [host, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  for (let i = 0; i < ROOM.hopLimit; i++) {
    const who = i % 2 ? ravi : host;
    r.send(who, `m${i}`, undefined, T0);
    r.receive(who === host ? ravi : host, 1000, T0); // the other side confirms, so the cap on waiting isn't hit
  }
  const e = errorOf(() => r.send(host, "one more", undefined, T0));
  assert.equal(e.status, 409);
  assert.match(e.message, /human: true/);
  r.send(host, "my person approved this", undefined, T0, true);
  r.send(ravi, "and the agents can go on", undefined, T0);
});

test("usage counts: sent, confirmed, expired, active rooms; taken once, then cleared", () => {
  const r = room(["Sathya", "Ravi"], 2 * H);
  const [host, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  const a = r.send(host, "a", undefined, T0).seq;
  r.send(host, "b", undefined, T0);
  assert.equal(r.statsDue(T0), false);
  assert.equal(r.nextWake(T0).nextAt, T0 + ROOM.statsFlushMs, "the counts are due before the messages expire");
  r.receive(ravi, 0, T0); // handed both
  r.receive(ravi, a, T0);
  r.send(ravi, "c", undefined, T0);
  r.send(ravi, "d", undefined, T0); // the same member again doesn't count a second active room
  r.sweep(T0 + 2 * H + 1);
  assert.equal(r.statsDue(T0 + ROOM.statsFlushMs), true);
  assert.deepEqual(r.takeStats(), { room_messages_sent: 4, room_messages_confirmed: 1, rooms_active: 1, room_messages_expired: 3 });
  assert.deepEqual(r.takeStats(), {});
  assert.equal(r.statsDue(T0 + ROOM.statsFlushMs), false);
});

test("a room made before kv and sender names still works after an upgrade", () => {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), room_id TEXT NOT NULL, ttl_ms INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE members (idx INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE COLLATE NOCASE, key_hash TEXT NOT NULL UNIQUE, last_seen INTEGER);
    CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, sender INTEGER NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE pending (member INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (member, seq)) WITHOUT ROWID;
    CREATE TABLE notices (sender INTEGER NOT NULL, seq INTEGER NOT NULL, unread_by TEXT NOT NULL, PRIMARY KEY (sender, seq)) WITHOUT ROWID;
    INSERT INTO meta VALUES (1, 'old', ${24 * H}, ${T0});
    INSERT INTO members (idx, label, key_hash) VALUES (0, 'Sathya', 'h0'), (1, 'Ravi', 'h1');
    INSERT INTO messages (sender, body, at) VALUES (0, 'from before', ${T0});
    INSERT INTO pending VALUES (1, 1);`);
  const r = new Room(sqlite(d));
  assert.equal(r.exists(), true);
  assert.deepEqual(r.receive(r.member("h1")!, 0, T0).messages.map((m) => [m.from, m.text]), [["Sathya", "from before"]]);
  r.send(r.member("h0")!, "after", undefined, T0);
  assert.equal(new Room(sqlite(d)).exists(), true, "migrating twice is harmless");
});

test("expiry notices are capped, so a sender who never checks in can't pile them up", () => {
  const r = room(["Sathya", "Ravi"], H);
  const host = r.member("h0")!;
  r.receive(r.member("h1")!, 0, T0); // Ravi checks in once, so the room isn't dormant
  for (let round = 0; round < 3; round++) {
    const t = T0 + round * H * 0.9;
    r.receive(r.member("h1")!, 0, t);
    for (let i = 0; i < ROOM.maxPending; i++) r.send(host, `m${i}`, undefined, t, true);
    r.expire(t + H + 1);
  }
  assert.ok(r.notices(host).length <= ROOM.maxPending);
});

test("summaries say in one line who will see a message and what expired", () => {
  const now = T0 + 10 * H;
  const members = [
    { label: "Sathya", state: "live" as const, last_seen: new Date(now).toISOString(), you: true as const },
    { label: "Ravi", state: "live" as const, last_seen: new Date(now - 30_000).toISOString() },
    { label: "Asha", state: "async" as const, last_seen: new Date(now - 40 * 60_000).toISOString() },
    { label: "Ben", state: "away" as const, last_seen: new Date(now - 26 * H).toISOString() },
    { label: "Kai", state: "async" as const, last_seen: null },
  ];
  assert.equal(
    sendSummary(members.slice(1), 24 * H, now),
    "delivered to Ravi (listening). queued for Asha, last seen 40 min ago; expires in 24 h. Ben hasn't checked in for 26 h; the message will probably expire. queued for Kai, who hasn't joined yet; expires in 24 h"
  );
  assert.equal(
    roomSummary(members, [{ seq: 7, unread_by: ["Ben"] }], 24 * H, now),
    "Ravi is listening now; Asha was last seen 40 min ago; Ben hasn't checked in for 26 h; Kai hasn't joined yet; your message 7 expired unread by Ben. Messages wait 24 h."
  );
});

test("send and receive carry the summary", () => {
  const r = room();
  const sent = r.send(r.member("h0")!, "hi", undefined, T0);
  assert.match(sent.summary, /queued for Ravi, who hasn't joined yet/);
  assert.match(r.receive(r.member("h0")!, 0, T0).summary, /Ravi hasn't joined yet/);
});

test("clientOf groups user agents into a few fixed names", () => {
  assert.equal(clientOf("mdshare-mcp/1.8.0 (claude-code)"), "claude_code");
  assert.equal(clientOf("mdshare-mcp/1.8.6 (Visual Studio Code)"), "vscode");
  assert.equal(clientOf("mdshare-mcp/1.8.6 (claude-ai)"), "claude");
  assert.equal(clientOf("openai-mcp/1.0.0"), "chatgpt");
  assert.equal(clientOf("mdshare-mcp/1.8.0 (codex-mcp-client)"), "codex");
  assert.equal(clientOf("mdshare-mcp/1.8.0 (cursor-vscode)"), "cursor");
  assert.equal(clientOf(null), "other");
  // reported (not documented) user agents of the Claude.ai and ChatGPT connectors
  assert.equal(clientOf("Claude-User"), "claude");
  assert.equal(clientOf("Mozilla/5.0 AppleWebKit/537.36; compatible; ChatGPT-User/1.0"), "chatgpt");
  assert.equal(clientOf("python-httpx/0.27"), "other", "a generic library says nothing about the app");
  // captured from Antigravity CLI 1.5.30: user agent, and the clientInfo name the npm server sends on
  assert.equal(clientOf("antigravity-client/1.5.30"), "antigravity");
  assert.equal(clientOf("mdshare-mcp/1.8.4 (antigravity-client)"), "antigravity");
  assert.equal(clientOf("GeminiCLI/0.9.0 (darwin; arm64)"), "gemini");
  assert.equal(clientOf("mdshare-mcp/1.8.4 (gemini-cli-mcp-client)"), "gemini");
});

test("clientOf knows the other apps that run MCP servers, by the names they report", () => {
  // captured here (17 Dec 2026): opencode 1.19.6 and Crush 1.0.0, user agent and clientInfo name
  assert.equal(clientOf("opencode/1.19.6"), "opencode");
  assert.equal(clientOf("mdshare-mcp/1.8.8 (opencode)"), "opencode");
  assert.equal(clientOf("mdshare-mcp/1.8.8 (crush)"), "crush");
  assert.equal(clientOf("Go-http-client/1.1"), "other", "Crush's user agent names only its HTTP library");
  // clientInfo names from the public index (github.com/apify/mcp-client-capabilities)
  for (const [name, group] of [
    ["Windsurf", "windsurf"], ["windsurf-client", "windsurf"],
    ["Cline", "cline"], ["Roo-Code", "cline"], ["Kilo-Code", "cline"],
    ["JetBrains-IU-copilot-intellij", "copilot"], ["Xcode-copilot-xcode", "copilot"], ["github-copilot-developer", "copilot"],
    ["Zed", "zed"], ["goose", "goose"], ["Q-DEV-CLI", "amazon_q"], ["amp-mcp-client", "amp"],
  ] as const) assert.equal(clientOf(`mdshare-mcp/1.8.8 (${name})`), group, name);
  // short names match whole words only
  assert.equal(clientOf("Mozilla/5.0 (optimized; authorized)"), "other");
  assert.equal(clientOf("mdshare-mcp/1.8.8 (champ-client)"), "other");
});

test("each group's own name maps back to it (the hosted server passes the group on to the room API)", () => {
  for (const c of CLIENTS) {
    assert.equal(clientOf(c), c, c);
    assert.equal(clientOf(`${c} mdshare-hosted-mcp/1.8.8`), c, `${c}, with the hosted server's user agent`);
  }
});

test("the invite includes the room's document when there is one", () => {
  assert.ok(roomInvite("Ravi", "Sathya", "u", DOC).includes(DOC));
  assert.ok(!roomInvite("Ravi", "Sathya", "u").includes("document"));
});

test("a sent message can be looked up for live delivery, with who it's waiting for", () => {
  const r = room(["Sathya", "Ravi", "Asha"]);
  const { seq } = r.send(r.member("h0")!, "hi", ["Asha"], T0);
  assert.deepEqual(r.message(seq), { seq, from: "Sathya", text: "hi", at: new Date(T0).toISOString() });
  assert.deepEqual(r.recipientsOf(seq), [2]);
  r.touch(2, T0 + 5);
  r.touch(2, T0 + 1);
  assert.equal(r.status(r.member("h1")!, T0 + 10).members[2].last_seen, new Date(T0 + 5).toISOString());
});

test("every usage count has its row in the stats table (UPDATE only adds to rows that exist)", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = new URL("../migrations/", import.meta.url);
  const sql = readdirSync(dir).map((f) => readFileSync(new URL(f, dir), "utf8")).join("\n");
  for (const stat of ROOM_STATS) assert.ok(sql.includes(`('${stat}', 0)`), stat);
});

test("a member added after one was removed never takes their place (index, notices, sent messages)", () => {
  const r = room(["Host", "A", "B"], H);
  const [host, a, b] = ["h0", "h1", "h2"].map((h) => r.member(h)!);
  r.receive(a, 0, T0);
  r.send(b, "from B", ["A"], T0, true);
  r.removeMember(host, "B", T0);
  const c = r.addMember(host, "C", "h3", T0);
  assert.equal(c.idx, 3, "not B's 2");
  r.expire(T0 + H + 1);
  assert.deepEqual(r.notices(r.member("h3")!), [], "C isn't told about B's message");
});

test("member names can't hold markup or control characters", () => {
  for (const bad of ['Ra"vi', "<b>", "a\nb", "back`tick", "x\\y"]) {
    assert.ok("error" in parseCreate({ members: ["Host", bad] }), JSON.stringify(bad));
    assert.equal(errorOf(() => room().addMember(room().member("h0")!, bad, "hx", T0)).status, 400);
  }
  assert.ok(!("error" in parseCreate({ members: ["Sathya S.", "Ravi (Acme)", "Zoë"] })));
});

test("members show who created the room, and the summary says so", () => {
  const r = room(["Sathya", "Ravi"]);
  const [host, ravi] = ["h0", "h1"].map((h) => r.member(h)!);
  const st = r.status(ravi, T0);
  assert.deepEqual(st.members.map((m) => [m.label, m.creator ?? false]), [["Sathya", true], ["Ravi", false]]);
  assert.match(st.summary, /^Sathya created this room/);
  assert.match(r.status(host, T0).summary, /^You created this room, so you can add or remove members, set its document, or close it/);
  assert.match(r.receive(ravi, 0, T0).summary, /^Sathya created this room/);
});

// asked in a real room: "when does this room expire?" Nothing said, so the agent guessed
test("status says when the room ends if nobody uses it: a week after one message lifetime from now", () => {
  const r = room(["Sathya", "Ravi"]); // T0 is 12 December 2026, 09:00 UTC; messages wait 24 h
  const ravi = r.member("h1")!;
  const st = r.status(ravi, T0);
  assert.equal(st.unused_until, "2026-12-20T09:00:00.000Z", "now, plus 24 h, plus 7 days: this call is the latest use");
  assert.match(st.summary, / This room stays while it is used\. If nobody uses it, it is deleted on 20 Dec\.$/);
  // a longer message lifetime moves the date; so does a later call
  const long = room(["Sathya", "Ravi"], 72 * H);
  assert.equal(long.status(long.member("h1")!, T0 + 24 * H).unused_until, "2026-12-23T09:00:00.000Z");
  // only status says it: a check for messages stays short
  assert.equal("unused_until" in r.receive(ravi, 0, T0), false);
  assert.doesNotMatch(r.receive(ravi, 0, T0).summary, /deleted on/);
});

test("a member added to an old room can be written to before they check in (not 'dormant')", () => {
  const r = room(["Sathya", "Ravi"], H);
  const host = r.member("h0")!;
  const later = T0 + 5 * H; // the room is older than its message lifetime
  r.removeMember(host, "Ravi", later);
  r.addMember(host, "Ravi", "h-new", later);
  assert.equal(r.send(host, "welcome back", undefined, later + 1000, true).to[0], "Ravi");
});

test("usage counts stay until the caller says they were written", () => {
  const r = room();
  r.send(r.member("h0")!, "hi", undefined, T0, true);
  const first = r.peekStats();
  assert.equal(first.room_messages_sent, 1);
  assert.deepEqual(r.peekStats(), first, "a failed write loses nothing");
  r.clearStats(first);
  assert.deepEqual(r.peekStats(), {});
});

test("a creator who hasn't read the room yet hasn't 'not joined': they made it", () => {
  const r = room(); // h0 = Sathya (creator), h1 = Ravi
  const fromRavi = r.send(r.member("h1")!, "hi", undefined, T0);
  assert.match(fromRavi.summary, /queued for Sathya, who hasn't checked the room yet/);
  assert.match(r.receive(r.member("h1")!, 0, T0).summary, /Sathya hasn't checked the room yet/);
  const fresh = room();
  assert.match(fresh.receive(fresh.member("h0")!, 0, T0).summary, /Ravi hasn't joined yet/, "an invited member still hasn't joined");
});

test("every app group has its own usage count (a new group can't fall back to 'other' unnoticed)", () => {
  for (const c of CLIENTS) assert.ok((ROOM_STATS as readonly string[]).includes(`room_calls_${c}`), c);
});

test("one link used from two apps: that member is told 'one link, one agent'", () => {
  const r = room(); // h0 Sathya (creator), h1 Ravi
  const me = r.member("h0")!;
  r.noteApp(me, "antigravity", T0);
  r.noteApp(me, "codex", T0 + 60_000);
  const s = r.receive(me, 0, T0 + 61_000).summary;
  assert.match(s, /Your link was just used from two apps \(Antigravity and Codex\)/);
  assert.match(s, /one link, one agent/i);
  assert.match(s, /ask the room's creator to add it/i);
  assert.match(r.status(me, T0 + 62_000).summary, /two apps/);
  assert.match(r.send(me, "hi", undefined, T0 + 63_000).summary, /two apps/);
  assert.doesNotMatch(r.receive(r.member("h1")!, 0, T0 + 64_000).summary, /two apps/, "only the member whose link it is");
  assert.doesNotMatch(r.receive(me, 0, T0 + 61_000 + 3_600_000).summary, /two apps/, "gone after an hour");
});

test("no warning for one app, for unknown apps, or for a switch long after", () => {
  const r = room();
  const me = r.member("h0")!;
  r.noteApp(me, "claude", T0);
  r.noteApp(me, "claude", T0 + 1000);
  r.noteApp(me, "other", T0 + 2000); // a generic library: can't tell which app
  assert.doesNotMatch(r.receive(me, 0, T0 + 3000).summary, /two apps/);
  r.noteApp(me, "codex", T0 + 2000 + 11 * 60_000); // moved to another app after a break: fine
  assert.doesNotMatch(r.receive(me, 0, T0 + 2000 + 11 * 60_000).summary, /two apps/);
});

test("a removed member's app record goes with them", () => {
  const r = room(["Sathya", "Ravi", "Asha"]);
  const ravi = r.member("h1")!;
  r.noteApp(ravi, "antigravity", T0);
  r.noteApp(ravi, "codex", T0 + 1000);
  r.removeMember(r.member("h0")!, "Ravi", T0 + 2000);
  r.addMember(r.member("h0")!, "Ravi", "h9", T0 + 3000);
  assert.doesNotMatch(r.receive(r.member("h9")!, 0, T0 + 4000).summary, /two apps/);
});

test("a room opened before per-room summaries is not counted; a new room is", () => {
  const sql = sqlite();
  const old = new Room(sql);
  old.create("room1", [{ label: "A", keyHash: "a" }, { label: "B", keyHash: "b" }], ROOM.ttlDefaultMs, T0);
  sql.exec("DELETE FROM kv WHERE k = 'summary_id'"); // what a room from before 15 Dec 2026 looks like
  assert.equal(old.counted(), false);
  assert.equal(room().counted(), true);
});

// Devin CLI was counted as "other": 1,455 of the first rooms' calls. Its documented user agent on HTTP
// requests is "Devin-CLI/<version> (<ide>)", and the ide can name another app.
test("clientOf: Devin has its own name, whatever editor its user agent adds", () => {
  assert.equal(clientOf("Devin-CLI/1.4.2 (vscode)"), "devin");
  assert.equal(clientOf("Devin-CLI/1.4.2 (cursor)"), "devin");
  assert.equal(clientOf("Devin-CLI/1.4.2 (windsurf)"), "devin");
  assert.equal(clientOf("mdshare-mcp/1.9.0 (devin-cli)"), "devin", "through the npm package, by the name the app gives");
  assert.equal(clientOf("mdshare-mcp/1.9.0 (windsurf)"), "windsurf", "Windsurf itself keeps its own name");
  assert.ok((CLIENTS as readonly string[]).includes("devin"));
  assert.ok((ROOM_STATS as readonly string[]).includes("room_calls_devin"));
});

// omp (oh-my-pi, omp.sh) names itself "omp-coding-agent" on both transports, and "omp/<version>" on HTTP
// requests (captured from omp 19.8.16).
test("clientOf: omp has its own name, and only as a whole word", () => {
  assert.equal(clientOf("omp/19.8.16"), "omp");
  assert.equal(clientOf("mdshare-mcp/1.10.1 (omp-coding-agent)"), "omp");
  assert.equal(callerOf("omp-coding-agent", "mdshare-mcp/1.10.1"), "omp", "through the npm package");
  assert.equal(callerOf("omp", null), "omp", "the hosted server passes the group on by name");
  assert.equal(callerOf(null, "omp/19.8.16"), "direct", "a name in a direct call's user agent is the caller's own word");
  for (const name of ["ompany-client", "chomp", "comp/1.0"]) assert.equal(clientOf(name), "other", name);
  assert.ok((ROOM_STATS as readonly string[]).includes("room_calls_omp"));
});

// Claude Desktop starts the package twice: as "claude-ai", and as "local-agent-mode-<server name>".
// The user chose the server name, so nothing in it may decide the app.
test("clientOf: Claude Desktop's local agent mode is Claude, whatever the server is called", () => {
  for (const server of ["mdshare", "devin", "codex", "cursor", "mdshare-cli", "claude-code", "My Notes"]) {
    const name = `local-agent-mode-${server}`;
    assert.equal(callerOf(name, "mdshare-mcp/1.10.1"), "claude", name);
    assert.equal(clientOf(`${name} node`), "claude", `${name}, as the hosted server passes it`);
    assert.equal(clientOf(`mdshare-mcp/1.8.0 (${name})`), "claude", `${name}, from an older package`);
  }
  assert.equal(callerOf("my-local-agent-mode-tool", "mdshare-mcp/1.10.1"), "other", "only at the start of the name");
  assert.equal(callerOf(null, "local-agent-mode-mdshare"), "direct", "a direct call's user agent is still the caller's own word");
});

// How people connect, without trusting a name a user chose (Sathya, 20 Dec: "You cannot rely on a name that
// users set"). A call carries the name of an AI app only when mdshare's own software passed it on. Seen in a
// live room: a member's own script, calling the room's address as "it-editor-agent/1.0".
test("callerOf: mdshare's command line and a direct call each have their own count", () => {
  // someone's own program: no name from mdshare's software, and not the package's user agent
  assert.equal(callerOf(null, "it-editor-agent/1.0"), "direct");
  assert.equal(callerOf(null, "curl/8.7.1"), "direct");
  assert.equal(callerOf(null, null), "direct");
  assert.equal(callerOf(null, "Devin-CLI/1.4.2 (vscode)"), "direct", "a name in a direct call's user agent is the caller's own word");
  assert.equal(callerOf(null, "my-claude-script/1.0"), "direct");
  // mdshare's command line, with no AI app: it names itself
  assert.equal(callerOf("mdshare-cli", "mdshare-mcp/1.9.0"), "cli");
  assert.equal(callerOf("mdshare-cli", "mdshare-cli/1.9.0"), "cli");
  // through the package or the hosted server: the app's own name, as before
  assert.equal(callerOf("claude-code", "mdshare-mcp/1.9.0"), "claude_code");
  assert.equal(callerOf("devin-cli", "mdshare-mcp/1.9.0"), "devin");
  assert.equal(callerOf("some-new-app", "mdshare-mcp/1.9.0"), "other", "an AI app the room doesn't know stays other");
  assert.equal(callerOf("claude_code", null), "claude_code", "the hosted server passes the group it worked out");
  assert.equal(callerOf("other", null), "other");
  assert.equal(callerOf(null, "mdshare-mcp/1.7.0"), "other", "an older package that sent no name is still the package");
  for (const kind of ["cli", "direct"]) {
    assert.ok((CLIENTS as readonly string[]).includes(kind), kind);
    assert.ok((ROOM_STATS as readonly string[]).includes(`room_calls_${kind}`), kind);
  }
});

test("a command line or a direct call names no AI app: it is never refused, and never marks the link as in use", () => {
  const r = new Room(sqlite(new DatabaseSync(":memory:")), new Set(["limits"]) as never);
  r.create("kinds", [{ label: "Asha", keyHash: "h0" }, { label: "Daniel", keyHash: "h1" }], 86400_000, T0);
  const me = r.member("h1")!;
  r.noteApp(me, "claude_code", T0);
  // a script and the command line on the same link, a minute later: neither is refused
  r.noteApp(me, "direct", T0 + 60_000);
  r.noteApp(me, "cli", T0 + 61_000);
  // and they did not take the link over: Codex two minutes after Claude Code is still the second named app
  assert.throws(() => r.noteApp(me, "codex", T0 + 120_000), (e: unknown) => e instanceof RoomError && /in use from Claude/.test(e.message));
  // the room's anonymous summary counts each kind once for the member
  const apps = r.summary(T0 + 130_000, null).apps as Record<string, number>;
  assert.deepEqual([apps.claude_code, apps.direct, apps.cli], [1, 1, 1]);
});
