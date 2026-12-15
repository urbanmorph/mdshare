import { useState } from "react";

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
      className="shrink-0 min-h-11 min-w-[76px] px-3.5 rounded-lg border border-accent-tint-strong bg-accent-tint text-accent-soft text-sm font-medium hover:bg-accent-tint-strong transition-colors"
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : "Copy"}
    </button>
    {/* Beside the button: its aria-label hides what's inside it. */}
    <span aria-live="polite" className="sr-only">
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy. Select the text and copy it." : ""}
    </span>
    </>
  );
}
