import { useState } from "react";
import { copyText, copyTone, COPY_BUTTON, COPY_LABEL, COPY_ANNOUNCE, COPY_OUTLINE, type CopyState } from "../../lib/copy-text";

/**
 * Copies text and says "Copied"; with appendPageUrl, the text is followed by this page's own
 * address, read at click time (a room invite). Where the clipboard is blocked it asks the person
 * to select and copy instead.
 */
export function CopyButton({ text, label, appendPageUrl = false }: { text: string; label: string; appendPageUrl?: boolean }) {
  const [state, setState] = useState<CopyState>("idle");
  const copy = async () => setState(await copyText(appendPageUrl ? text + window.location.href : text));
  return (
    <>
    <button
      type="button"
      onClick={copy}
      aria-label={label}
      className={`${COPY_BUTTON} min-h-11 min-w-[88px] ${copyTone(state, COPY_OUTLINE)}`}
    >
      {COPY_LABEL[state]}
    </button>
    {/* Beside the button: its aria-label hides what's inside it. */}
    <span aria-live="polite" className="sr-only">{COPY_ANNOUNCE[state]}</span>
    </>
  );
}
