// Font subsets for the share card, from Google Fonts. Each title is its own subset, so the
// per-isolate cache is capped (oldest out first), and a slow font server can't hold up the card.

// Google Fonts serves woff2 to modern UAs; resvg decodes woff2 directly.
const FONT_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
export const FONT_CACHE_MAX = 100;
const FONT_TIMEOUT_MS = 3000;

const fontCache = new Map<string, Uint8Array>();
export const fontCacheSize = () => fontCache.size;

/** The font subset covering `text`, or null on any failure (the card then uses its fallback). */
export async function loadFontSubset(family: string, weight: number, text: string, timeoutMs = FONT_TIMEOUT_MS): Promise<Uint8Array | null> {
  const url = `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:wght@${weight}&text=${encodeURIComponent(text)}`;
  const hit = fontCache.get(url);
  if (hit) return hit;
  try {
    const signal = AbortSignal.timeout(timeoutMs); // one budget for both requests
    const cssRes = await fetch(url, { headers: { "User-Agent": FONT_UA }, signal });
    if (!cssRes.ok) return null;
    const css = await cssRes.text();
    const i = css.indexOf("url(");
    if (i === -1) return null;
    const fontRes = await fetch(css.slice(i + 4, css.indexOf(")", i)), { signal });
    if (!fontRes.ok) return null;
    const bytes = new Uint8Array(await fontRes.arrayBuffer());
    if (fontCache.size >= FONT_CACHE_MAX) fontCache.delete(fontCache.keys().next().value!);
    fontCache.set(url, bytes);
    return bytes;
  } catch {
    return null;
  }
}
