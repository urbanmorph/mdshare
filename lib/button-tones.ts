/** The colours of a button or a link that looks like one. Sizes stay with each control;
 *  the colours live here, so every page uses the same three. */
export const BUTTON_TONE = {
  /** The main action: Create, Share, Post. One per view. */
  primary: "bg-accent-fill hover:bg-accent-fill-hover text-on-accent",
  /** Another way to go on. */
  secondary: "bg-surface hover:bg-raised border border-line text-fg-soft",
  /** A link that should still look tappable. */
  quiet: "bg-transparent hover:bg-surface text-muted hover:text-fg",
} as const;

export type ButtonTone = keyof typeof BUTTON_TONE;

/** A document page's panel button (Comments, Share links): filled while its panel is open. */
export const panelButton = (open: boolean) =>
  `tap inline-flex items-center justify-center p-2 sm:px-4 sm:py-1.5 rounded-full border text-sm font-semibold transition-colors ${
    open ? "border-accent-fill bg-accent-fill text-on-accent" : "border-line-strong hover:bg-raised text-fg-strong"
  }`;
