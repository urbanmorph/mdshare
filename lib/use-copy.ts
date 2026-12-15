import { useCallback, useEffect, useRef, useState } from "react";
import { COPY_LABEL, writeClipboard } from "./copy-text.ts";

export { writeClipboard };

// The copy buttons' "Copied" flash: one timer per hook, cleared on unmount, and a clipboard
// that refuses (insecure context, denied permission) asks for a manual copy. The words and the
// clipboard call are lib/copy-text.ts's, shared with every other Copy button.

export interface CopyStatus {
  id: string;
  ok: boolean;
}

interface Clock<T> {
  set(fn: () => void, ms: number): T;
  clear(id: T | undefined): void;
}

const realClock: Clock<ReturnType<typeof setTimeout>> = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id),
};

/** The hook's logic without React: report each copy, clear it after `ms`, stop on dispose. */
export function createCopier<T>(
  write: (text: string) => Promise<boolean>,
  onChange: (status: CopyStatus | null) => void,
  ms: number,
  clock: Clock<T>,
) {
  let timer: T | undefined;
  let disposed = false;
  return {
    async copy(text: string, id: string): Promise<boolean> {
      const ok = await write(text);
      if (disposed) return ok;
      clock.clear(timer);
      onChange({ id, ok });
      timer = clock.set(() => onChange(null), ms);
      return ok;
    },
    dispose() {
      disposed = true;
      clock.clear(timer);
    },
  };
}

/**
 * `copy(text, id)` copies and flashes `id`; `label(id, idle)` is the button text:
 * COPY_LABEL's "Copied" or "Select and copy", or `idle`. `copied(id)` is true while the flash shows.
 */
export function useCopy(ms = 2000) {
  const [status, setStatus] = useState<CopyStatus | null>(null);
  const copier = useRef<ReturnType<typeof createCopier> | null>(null);

  useEffect(() => {
    const c = createCopier((text) => writeClipboard(text), setStatus, ms, realClock);
    copier.current = c;
    return () => c.dispose();
  }, [ms]);

  const copy = useCallback(
    (text: string, id = "") => copier.current?.copy(text, id) ?? Promise.resolve(false),
    [],
  );
  const copied = (id = "") => status?.id === id && status.ok;
  const label = (id: string, idle: string) =>
    status?.id !== id ? idle : status.ok ? COPY_LABEL.copied : COPY_LABEL.failed;

  return { copy, copied, label };
}
