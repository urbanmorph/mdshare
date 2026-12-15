import { useSyncExternalStore } from "react";

/** Tailwind's lg: from here the document's side panel is a column, below it a drawer. */
const WIDE = "(min-width: 1024px)";

const subscribe = (onChange: () => void) => {
  const mq = window.matchMedia(WIDE);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
};

/** Whether the screen is wide enough for the side panel to sit beside the document. */
export function useWideScreen(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches, () => true);
}
