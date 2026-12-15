import { useEffect, useEffectEvent, useRef } from "react";
import { trapIndex } from "./focus-keys.ts";

/** Focus is in something the person types into: the editor, or a text field. */
const isTyping = (e: HTMLElement | null) => !!e && (e.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.tagName));

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keyboard behaviour for a dialog or side panel while `open`: focus moves into it, Escape calls
 * `onClose`, and focus goes back to where it was when it closes. With `trap`, Tab stays inside
 * (a modal). Attach the returned ref to the dialog's container.
 */
export function useDialog<T extends HTMLElement>(open: boolean, onClose: () => void, { trap = true } = {}) {
  const ref = useRef<T>(null);
  const close = useEffectEvent(onClose);
  const firstRun = useRef(true);

  useEffect(() => {
    // Open when the page loads (a panel restored from last time): keyboard works, focus stays put.
    const onLoad = firstRun.current;
    firstRun.current = false;
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const items = () => [...(el?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    // Focus the dialog itself (it carries tabIndex -1), so a screen reader reads its name first.
    // A panel opened while typing (a shortcut, or Comment on a selection) leaves focus where it is.
    if (!onLoad && (trap || !isTyping(opener))) el?.focus();

    const onKey = (e: KeyboardEvent) => {
      // A panel beside the page closes only when focus is in it, and not from a text field:
      // closing it would throw away a half-written comment.
      const active = document.activeElement as HTMLElement | null;
      if (e.key === "Escape" && (trap || (el?.contains(active) && !isTyping(active)))) {
        e.preventDefault();
        close();
      } else if (e.key === "Tab" && trap && el) {
        const list = items();
        const next = trapIndex(list.length, list.indexOf(document.activeElement as HTMLElement), e.shiftKey);
        if (next !== null) {
          e.preventDefault();
          list[next].focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      // Back to the button that opened it, if it's still on the page.
      if (opener?.isConnected) opener.focus();
    };
  }, [open, trap]);

  return ref;
}
