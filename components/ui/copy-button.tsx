import { useState } from "react";
import { BUTTON_TONE } from "../../lib/button-tones";

/**
 * Copies text and says "Copied"; with appendPageUrl, the text is followed by this page's own
 * address, read at click time (a room invite). Where the clipboard is blocked it asks the person
 * to select and copy instead.
 */
export function CopyButton({ text, label, appendPageUrl = false }: { text: string; label: string; appendPageUrl?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(appendPageUrl ? text + window.location.href : text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };
  return (
    <>
    <button
      type="button"
      onClick={copy}
      aria-label={label}
      className={`shrink-0 inline-flex items-center justify-center gap-1.5 min-h-11 min-w-[88px] px-4 rounded-lg text-sm font-semibold transition-colors ${
        state === "copied" ? "bg-success-fill text-success-ink" : BUTTON_TONE.primary
      }`}
    >
      {state === "idle" && (
        <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 15V5a2 2 0 012-2h10" />
        </svg>
      )}
      {state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : "Copy"}
    </button>
    {/* Beside the button: its aria-label hides what's inside it. */}
    <span aria-live="polite" className="sr-only">
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy. Select the text and copy it." : ""}
    </span>
    </>
  );
}
