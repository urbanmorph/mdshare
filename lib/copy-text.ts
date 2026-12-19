import { BUTTON_TONE } from "./button-tones.ts";

// Everything a Copy button shares: CopyButton, the useCopy hook (Home, Share links), the More
// menu, and the script that adds a Copy button to the code blocks of the content pages
// (CodeCopy.astro). No React here, so that script stays framework-free.

export type CopyState = "idle" | "copied" | "failed";

/** What the button says. */
export const COPY_LABEL: Record<CopyState, string> = { idle: "Copy", copied: "Copied", failed: "Select and copy" };

/** What a screen reader hears (an aria-live region beside the button). */
export const COPY_ANNOUNCE: Record<CopyState, string> = {
  idle: "",
  copied: "Copied",
  failed: "Couldn't copy. Select the text and copy it.",
};

/** The button's own colour (solid orange by default), then the one green once copied. */
export const copyTone = (state: CopyState, idle: string = BUTTON_TONE.primary) =>
  state === "copied" ? "border-success-fill bg-success-fill text-success-ink" : idle;

/** The one Copy button on the site's pages (the app picker, the invite, code blocks, the words to say):
 *  round and outlined. Each adds its height; copyTone(state, COPY_OUTLINE) gives its colours. */
export const COPY_BUTTON = "inline-flex shrink-0 items-center justify-center rounded-full border px-4 text-[15px] font-semibold transition-colors";
export const COPY_OUTLINE = "border-muted bg-transparent text-fg-strong hover:border-fg-strong";

type Clipboard = { writeText(text: string): Promise<void> } | undefined;

/** Writes to the clipboard; never rejects. False where the browser blocks it (insecure page, denied). */
export async function writeClipboard(text: string, clipboard: Clipboard = globalThis.navigator?.clipboard): Promise<boolean> {
  try {
    if (!clipboard) return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Puts text on the clipboard. Where the browser blocks it, the person is asked to copy by hand. */
export async function copyText(text: string): Promise<CopyState> {
  return (await writeClipboard(text)) ? "copied" : "failed";
}
