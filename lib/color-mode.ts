import { useEffect, useState } from "react";

// Light or dark is chosen by the script in Layout.astro, which runs before the page paints and
// exposes window.mdshareMode. These helpers let React read and change the choice.

export type ModeChoice = "system" | "light" | "dark";

declare global {
  interface Window {
    mdshareMode?: { get(): ModeChoice; set(choice: ModeChoice): void };
  }
}

/** The reader's choice (System, Light or Dark), kept in step with changes from anywhere. */
export function useModeChoice(): [ModeChoice, (choice: ModeChoice) => void] {
  const [choice, setChoice] = useState<ModeChoice>(() => window.mdshareMode?.get() ?? "system");
  useEffect(() => {
    const update = () => setChoice(window.mdshareMode?.get() ?? "system");
    window.addEventListener("mdshare-mode", update);
    return () => window.removeEventListener("mdshare-mode", update);
  }, []);
  return [choice, (next) => window.mdshareMode?.set(next)];
}

/** Mod+Shift+J: the other mode from the one on screen, remembered as a choice. */
export function switchLightDark(): void {
  window.mdshareMode?.set(document.documentElement.dataset.mode === "light" ? "dark" : "light");
}
