export interface SaveOptions {
  /** Send with fetch keepalive, so the save finishes after the tab is hidden or closed. */
  keepalive?: boolean;
}

/**
 * Whether an editor "update" is an edit by the person. Tiptap also reports changes its own rules
 * append (TrailingNode adds an empty paragraph after a final list, table or code block); those
 * ride on a transaction that did not change the document itself. Saving them re-wrote documents
 * that were only opened, in the editor's own markdown style.
 */
export function isPersonEdit(e: { transaction: { docChanged: boolean } }): boolean {
  return e.transaction.docChanged;
}

/**
 * Saves the editor's markdown `delayMs` after the last change, or at once on flush()
 * (Cmd+S, the tab being hidden or closed).
 */
export function createDebouncedSave(
  read: () => string,
  save: (markdown: string, opts?: SaveOptions) => void,
  delayMs: number
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const flush = (opts?: SaveOptions) => {
    if (!timer) return;
    cancel();
    save(read(), opts);
  };
  return {
    schedule() {
      cancel();
      timer = setTimeout(flush, delayMs);
    },
    flush,
    cancel,
    /** Whether there are edits not yet sent. */
    pending: () => timer !== null,
  };
}
