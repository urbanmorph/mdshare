// Fonts for the share card, from mdshare's own static files (public/fonts/og/, SIL OFL). Never from a
// font service: it would see each document's title. Chinese, Japanese and Korean fonts are several MB
// each, too heavy to load per card, so a title in those scripts gets the standard card instead.

/** Card fonts we host, by the family name lib/detect-script.ts and the card's SVG use. */
export const OG_FONT_FILES: Record<string, string> = {
  "Noto Sans": "/fonts/og/NotoSans-Bold.ttf", // Latin, Greek, Cyrillic, and the card's wordmark
  "Noto Naskh Arabic": "/fonts/og/NotoNaskhArabic-Bold.ttf",
  "Noto Sans Hebrew": "/fonts/og/NotoSansHebrew-Bold.ttf",
  "Noto Sans Devanagari": "/fonts/og/NotoSansDevanagari-Bold.ttf",
  "Noto Sans Thai": "/fonts/og/NotoSansThai-Bold.ttf",
};

export const hasOgFont = (family: string) => family in OG_FONT_FILES;

/** Reads a static asset by path (in the Worker: env.ASSETS.fetch). */
export type AssetFetch = (path: string) => Promise<Response>;

// A handful of fonts, under 1 MB together: kept for the isolate's life once read.
const fontCache = new Map<string, Uint8Array>();
export const fontCacheSize = () => fontCache.size;

/** The whole font for `family`, or null if we don't host one or it can't be read (the card then falls back). */
export async function loadOgFont(family: string, fetchAsset: AssetFetch): Promise<Uint8Array | null> {
  const path = OG_FONT_FILES[family];
  if (!path) return null;
  const hit = fontCache.get(path);
  if (hit) return hit;
  try {
    const res = await fetchAsset(path);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    fontCache.set(path, bytes);
    return bytes;
  } catch {
    return null;
  }
}
