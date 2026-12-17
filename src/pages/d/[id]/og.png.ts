import type { APIRoute } from "astro";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
// The Cloudflare adapter bundles this .wasm import as a WebAssembly.Module.
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { getDB } from "../../../../lib/db";
import { resolveDocument, isExpired, underReview } from "../../../../lib/permissions";
import { rateLimit } from "../../../../lib/request";
import { detectScript } from "../../../../lib/detect-script";
import { stripForOgTitle, wrapTitle, buildCardSvg } from "../../../../lib/og-image";
import { env } from "cloudflare:workers";
import { loadOgFont, hasOgFont } from "../../../../lib/og-fonts";

export const prerender = false;

const SITE = "https://mdshare.live";
const FALLBACK = `${SITE}/og.png`;
// initWasm may run only once per isolate; cache the promise.
let wasmReady: Promise<unknown> | null = null;
const ensureWasm = () => (wasmReady ??= initWasm(resvgWasm));

// Per-doc Open Graph card: the doc's title in its own script, rasterised on the
// edge by resvg (rustybuzz shaping handles every script), with fonts from our own
// static files (lib/og-fonts.ts), so no font service sees the title. Same ?key gate
// as the page so the title never leaks. Any failure falls back to the static card.
export const GET: APIRoute = async ({ params, request }) => {
  const id = params.id!;
  const key = new URL(request.url).searchParams.get("key");
  if (!key) return Response.redirect(FALLBACK, 302);
  // rendering is the costly part: past the limit, the static card
  if (rateLimit(request, "og", { max: 30, windowSec: 60 })) return Response.redirect(FALLBACK, 302);

  try {
    const resolved = await resolveDocument(getDB(), key, id);
    const doc = resolved?.doc;
    if (!doc || isExpired(doc.expires_at) || underReview(doc.hidden_at, resolved.permission)) return Response.redirect(FALLBACK, 302);

    const loc = detectScript(doc.content || doc.title || "");
    const title = stripForOgTitle(doc.title || "Untitled");
    const lines = wrapTitle(title, { script: loc.script });
    const titleFamily = loc.fontFamily ?? "Noto Sans";
    // a script we don't host a font for (Chinese, Japanese, Korean): the standard card
    if (!hasOgFont(titleFamily)) return Response.redirect(FALLBACK, 302);

    // Noto Sans covers the wordmark and footer (and a Latin, Greek or Cyrillic title);
    // another script also needs its own font.
    const readAsset = (path: string) => env.ASSETS.fetch(new URL(path, SITE));
    const fonts: Uint8Array[] = [];
    for (const family of new Set(["Noto Sans", titleFamily])) {
      const font = await loadOgFont(family, readAsset);
      if (!font) return Response.redirect(FALLBACK, 302);
      fonts.push(font);
    }

    await ensureWasm();
    const svg = buildCardSvg({ lines, titleFamily, dir: loc.dir, script: loc.script });
    const png = new Resvg(svg, {
      font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Noto Sans" },
    })
      .render()
      .asPng();
    if (png.byteLength < 100) throw new Error("empty render");

    // asPng() returns a new, unshared buffer; the type only says ArrayBufferLike.
    return new Response(png as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=300, s-maxage=86400",
      },
    });
  } catch {
    return Response.redirect(FALLBACK, 302);
  }
};
