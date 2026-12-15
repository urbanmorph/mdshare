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
