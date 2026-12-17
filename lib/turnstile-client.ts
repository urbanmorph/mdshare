// Cloudflare Turnstile, the browser's half: an invisible check that gives a one-time token, which
// the server verifies (lib/turnstile.ts). The script loads only when it's needed (the report
// dialog opens, or someone starts using the paste box on /new), so pages don't carry it.

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
// Cloudflare's invisible test key: always passes, for local development.
const TEST_SITE_KEY = "1x00000000000000000000BB";
/** The mdshare.live widget's site key (public; invisible mode). Its secret is the Worker secret TURNSTILE_SECRET. */
export const SITE_KEY = "0x4AAAAAAGy1GZm5wKVGChkJ";

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string | undefined;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

/** The site key for this host, or null where there is no check. */
export function siteKeyFor(hostname: string): string | null {
  if (hostname === "mdshare.live") return SITE_KEY || null;
  if (hostname === "localhost" || hostname === "127.0.0.1") return TEST_SITE_KEY;
  return null;
}

let script: Promise<TurnstileApi> | null = null;
function loadScript(): Promise<TurnstileApi> {
  return (script ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT_URL;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile didn't start")));
    s.onerror = () => reject(new Error("Turnstile didn't load"));
    document.head.appendChild(s);
  }).catch((err) => {
    script = null; // let a later call try again
    throw err;
  }));
}

// A token fetched early (prepareTurnstile), so the action doesn't wait for the check. Tokens last
// 5 minutes and work once; one older than 4 minutes is dropped.
const KEEP_MS = 4 * 60_000;
const ready = new Map<string, { at: number; token: Promise<string | null> }>();

/** Starts the check for `action` now, so turnstileToken has the token ready. Never throws. */
export function prepareTurnstile(action: "create" | "report"): void {
  if (!siteKeyFor(location.hostname) || ready.has(action)) return;
  ready.set(action, { at: Date.now(), token: check(action, 30_000) });
}

/**
 * A one-time token for `action`, or null when there is no check here or none comes within
 * `timeoutMs`. Uses the one prepareTurnstile started, if it's fresh. Never throws.
 */
export async function turnstileToken(action: "create" | "report", timeoutMs: number): Promise<string | null> {
  const early = ready.get(action);
  ready.delete(action);
  const token = early && Date.now() - early.at < KEEP_MS ? early.token : check(action, timeoutMs);
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  return Promise.race([token, timeout]);
}

async function check(action: string, timeoutMs: number): Promise<string | null> {
  const sitekey = siteKeyFor(location.hostname);
  if (!sitekey) return null;
  const el = document.createElement("div");
  el.style.cssText = "position:fixed;bottom:0;right:0;width:0;height:0;overflow:hidden";
  document.body.appendChild(el);
  let api: TurnstileApi | undefined;
  let id: string | undefined;
  const token = new Promise<string | null>((resolve) => {
    loadScript()
      .then((t) => {
        api = t;
        id = t.render(el, {
          sitekey,
          action,
          callback: (tok: string) => resolve(tok),
          "error-callback": () => resolve(null),
          "timeout-callback": () => resolve(null),
        });
      })
      .catch(() => resolve(null));
  });
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  try {
    return await Promise.race([token, timeout]);
  } finally {
    if (api && id) api.remove(id);
    el.remove();
  }
}
