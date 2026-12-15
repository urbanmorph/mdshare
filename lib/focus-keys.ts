// Where keyboard focus goes next, as pure functions, so the toolbar and dialogs share one rule.

/** The button a toolbar key moves to, or null when the key isn't a toolbar key. -1 = focus is outside. */
export function rovingIndex(count: number, current: number, key: string): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
      return current < 0 ? 0 : (current + 1) % count;
    case "ArrowLeft":
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** The item a menu key moves to (Down, Up, Home, End), or null for other keys. -1 = no item has focus. */
export function menuIndex(count: number, current: number, key: string): number | null {
  const toolbarKey = { ArrowDown: "ArrowRight", ArrowUp: "ArrowLeft", Home: "Home", End: "End" }[key];
  return toolbarKey ? rovingIndex(count, current, toolbarKey) : null;
}

/** Where Tab must go to stay inside a dialog, or null when the browser's own move stays inside. */
export function trapIndex(count: number, current: number, shift: boolean): number | null {
  if (count === 0) return null;
  if (current < 0) return shift ? count - 1 : 0;
  if (!shift && current === count - 1) return 0;
  if (shift && current === 0) return count - 1;
  return null;
}

/** A toolbar's own buttons, in order. Buttons of a dialog opened inside it (keyboard shortcuts)
 *  are not part of its arrow-key order. */
export function toolbarButtons(root: HTMLElement | null): HTMLButtonElement[] {
  return [...(root?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter((b) => !b.closest('[role="dialog"]'));
}
