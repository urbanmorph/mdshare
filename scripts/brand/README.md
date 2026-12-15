# Brand images

The icons and preview images, in the orange theme. The icons are an orange "m" on the dark tile; the full wordmark (md + orange share) is the logo and the preview images. Each PNG is a screenshot of a template here,
in a browser, at its exact size. The templates load the site's fonts from `public/fonts`.

| File | Template | Size | Notes |
|---|---|---|---|
| `public/og.png` | `og.html` | 1200 × 630 | The site's preview image (Layout.astro) |
| `public/og-agent-rooms.png` | `og-agent-rooms.html` | 1200 × 630 | The agent rooms page's preview image |
| `public/apple-touch-icon.png` | `icon.html?size=180&shape=square` | 180 × 180 | iOS rounds the corners itself |
| `public/favicon-512.png` | `icon.html?size=512` | 512 × 512 | Transparent corners |
| `public/favicon-192.png` | `icon.html?size=192` | 192 × 192 | Transparent corners |
| `public/favicon-48.png` | `icon.html?size=48` | 48 × 48 | Transparent corners |
| `public/favicon.ico` | `icon.html?size=16` and `?size=32` | 16 + 32 | `node scripts/brand/make-ico.mjs icon-16.png icon-32.png` |
| `public/logo.svg` | (hand-written SVG) | 256 × 256 | The logo in the site's JSON-LD |

`lib/brand-images.test.ts` checks the sizes and colours. Each shared document's own preview card
is drawn on the server by `lib/og-image.ts` in the same colours.
