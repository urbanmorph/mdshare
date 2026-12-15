// Test helper: reads the colour tokens from globals.css and measures WCAG contrast between them.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CSS = resolve(dirname(fileURLToPath(import.meta.url)), "../src/styles/globals.css");

export const STYLESHEET = () => readFileSync(CSS, "utf8");

/** The `--x: value;` declarations of the first block that starts with `selector {`. */
export function declarations(css: string, selector: string, prefix: string): Map<string, string> {
  const at = css.indexOf(`\n${selector} {`); // at the start of a line, so ".x" doesn't match "[…] .x"
  if (at < 0) return new Map();
  const start = at + 1;
  const body = css.slice(start, css.indexOf("\n}", start));
  return new Map([...body.matchAll(new RegExp(`--${prefix}([a-z0-9-]+):\\s*([^;]+);`, "g"))].map((m) => [m[1], m[2].trim()]));
}

/**
 * Every `--color-<name>` in the `@theme` block (not `@theme inline`) of globals.css. With a theme
 * name, the `[data-theme="<name>"]` values replace the default ones.
 */
export function themeTokens(css = STYLESHEET(), theme?: string): Map<string, string> {
  const block = css.match(/@theme\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const base = new Map([...block.matchAll(/--color-([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  if (!theme) return base;
  return new Map([...base, ...declarations(css, `[data-theme="${theme}"]`, "color-")]);
}

/** Linear sRGB channels of `#rgb`, `#rrggbb` or `oklch(L% C h)`, clamped to the sRGB gamut. */
export function linearRgb(value: string): [number, number, number] {
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return [0, 2, 4].map((i) => {
      const c = parseInt(full.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
  }
  const m = value.match(/^oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)$/);
  if (!m) throw new Error(`not a colour this helper reads: ${value}`);
  const [L, C, h] = [Number(m[1]) / 100, Number(m[2]), (Number(m[3]) * Math.PI) / 180];
  const [a, b] = [C * Math.cos(h), C * Math.sin(h)];
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s),
  ];
}

/** WCAG 2 contrast ratio between two colour values. */
export function contrast(a: string, b: string): number {
  const lum = (v: string) => {
    const [r, g, bl] = linearRgb(v);
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
