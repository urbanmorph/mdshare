/**
 * `prev` when `next` holds the same data, so a React state update with it is skipped.
 * Meant for the small JSON the poll returns (comments, who else is here).
 */
export function keepIfUnchanged<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

// Browsers refuse a keepalive request whose body is over 64 KiB; leave room for headers.
const KEEPALIVE_LIMIT = 60 * 1024;

/** Whether a body this size can be sent with `fetch(..., { keepalive: true })`. */
export function fitsKeepalive(body: string): boolean {
  return new TextEncoder().encode(body).length < KEEPALIVE_LIMIT;
}

/** Header values must be ByteStrings, so the name is percent-encoded; the server decodes it. */
export function authorHeader(name: string): string {
  return encodeURIComponent(name);
}

type TabStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

const tabStorage = (): TabStorage | null => {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
};

/** This tab's presence id. sessionStorage belongs to one tab and survives a reload, so reloading
 *  doesn't leave your old session counted as someone else until it expires. */
export function tabSessionId(storage: TabStorage | null = tabStorage()): string {
  const KEY = "mdshare-presence-id";
  try {
    const kept = storage?.getItem(KEY);
    if (kept) return kept;
  } catch {
    // storage blocked: a new id each load, as before
  }
  const id = Math.random().toString(36).slice(2);
  try {
    storage?.setItem(KEY, id);
  } catch {
    // not remembered
  }
  return id;
}
