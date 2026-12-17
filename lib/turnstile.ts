// Cloudflare Turnstile, the server's half: the browser sends its token (lib/turnstile-client.ts),
// and this asks Cloudflare whether it is real. The secret is the Worker secret TURNSTILE_SECRET.
// Reports need a pass to count toward hiding a document; documents made in a browser record the
// result (documents.bot_check) without being refused.

import type { DocumentSource } from "./document-source.ts";

export const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export { TURNSTILE_HEADER } from "./turnstile-header.ts";
// Cloudflare's tokens are at most 2048 characters.
const TOKEN_MAX = 2048;

export type BotCheck = "pass" | "fail" | "none";

/** Whether a new document records a check: only those made on the website (/new), in a browser. */
export function checksCreate(source: DocumentSource): boolean {
  return source === "paste" || source === "blank";
}

/** pass or fail as Cloudflare answers; none without a token or a secret, or when Cloudflare can't answer. */
export async function verifyTurnstile(
  token: string | null | undefined,
  secret: string | undefined,
  ip: string,
  fetcher: typeof fetch = fetch
): Promise<BotCheck> {
  if (!token || !secret) return "none";
  if (token.length > TOKEN_MAX) return "fail";
  const body = new FormData();
  body.set("secret", secret);
  body.set("response", token);
  if (ip) body.set("remoteip", ip);
  try {
    const res = await fetcher(SITEVERIFY, { method: "POST", body });
    if (!res.ok) return "none";
    const data = (await res.json()) as { success?: boolean };
    return data.success === true ? "pass" : "fail";
  } catch {
    return "none";
  }
}
