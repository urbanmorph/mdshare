/** Text styles more than one page or island uses. Colours come from the tokens (src/styles/globals.css). */

/** A link inside running text. */
export const TEXT_LINK =
  "text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors";

/** The line under a photo or the rooms page's clip. */
export const CAPTION = "text-[17px] leading-[1.45] text-fg";

/** A strip of figures (the home page's numbers, the rooms page's "A room in numbers"): Geist Mono figures
 *  in orange, a short label under each. Flex, not grid, so an item still hidden (data-room-proof) leaves
 *  no gap: the others share the row. */
export const FACT_STRIP = "m-0 flex list-none flex-wrap gap-x-6 gap-y-8 p-0";
export const FACT_ITEM = "flex min-w-0 flex-[1_1_150px] flex-col gap-1.5";
export const FACT_FIGURE = "font-mono text-[44px] font-semibold leading-none tracking-[-0.03em] text-accent";
export const FACT_LABEL = "text-base leading-snug text-fg";
