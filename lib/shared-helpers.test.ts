import { test } from "node:test";
import assert from "node:assert/strict";
import { safeGet, safeSet, safeRemove } from "./storage.ts";
import { apiUrl } from "./api-url.ts";

const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };

test("storage helpers return the fallback instead of throwing when storage is blocked", () => {
  (globalThis as { localStorage?: unknown }).localStorage = throwing;
  assert.equal(safeGet("k"), null);
  assert.doesNotThrow(() => safeSet("k", "v"));
  assert.doesNotThrow(() => safeRemove("k"));
});

test("storage helpers work", () => {
  const m = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  safeSet("a", "1");
  assert.equal(safeGet("a"), "1");
  safeRemove("a");
  assert.equal(safeGet("a"), null);
});

test("storage helpers are safe when there is no localStorage at all", () => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
  assert.equal(safeGet("k"), null);
});

test("apiUrl escapes the key and joins existing queries", () => {
  assert.equal(apiUrl("/api/d/x", "a+b/c=d"), "/api/d/x?key=a%2Bb%2Fc%3Dd");
  assert.equal(apiUrl("/api/d/x?since=1", "k"), "/api/d/x?since=1&key=k");
});


// components/ui/report-dialog.tsx used to build the report URL by hand from the page's address
test("apiUrl makes the report URL the report dialog built by hand, for any key in the page's address", () => {
  for (const page of [
    "https://mdshare.live/d/AbC_12-xyz?key=view_k3y",
    "https://mdshare.live/d/AbC_12-xyz?key=a%2Bb%2Fc%3Dd%20e&x=1",
    "https://mdshare.live/d/AbC_12-xyz?key=caf%C3%A9+%26",
    "https://mdshare.live/d/AbC_12-xyz",
  ]) {
    const url = new URL(page);
    const id = url.pathname.split("/")[2];
    const key = url.searchParams.get("key") ?? "";
    const byHand = `/api/d/${encodeURIComponent(id)}/report?key=${encodeURIComponent(key)}`;
    assert.equal(apiUrl(`/api/d/${encodeURIComponent(id)}/report`, key), byHand, page);
  }
});
