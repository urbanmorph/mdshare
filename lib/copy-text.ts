import { BUTTON_TONE } from "./button-tones.ts";

// Everything a Copy button shares, for the React button (CopyButton) and the script that adds a
// Copy button to the code blocks of the content pages (CodeCopy.astro).

export type CopyState = "idle" | "copied" | "failed";

/** What the button says. */
export const COPY_LABEL: Record<CopyState, string> = { idle: "Copy", copied: "Copied", failed: "Select and copy" };

/** What a screen reader hears (an aria-live region beside the button). */
export const COPY_ANNOUNCE: Record<CopyState, string> = {
  idle: "",
  copied: "Copied",
  failed: "Couldn't copy. Select the text and copy it.",
};

/** Solid orange, then green once copied. */
export const copyTone = (state: CopyState) => (state === "copied" ? "bg-success-fill text-success-ink" : BUTTON_TONE.primary);

/** Puts text on the clipboard. Where the browser blocks it, the person is asked to copy by hand. */
export async function copyText(text: string): Promise<CopyState> {
  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}
