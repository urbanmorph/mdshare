// The editor toolbar's box: its padding and border (TOOLBAR_FRAME) around one row of buttons as tall
// as TOOLBAR_ROW. So it is 57 px tall on a phone and 49 px from 640 px. While the editor loads, the
// document page reserves the same box (src/pages/d/[id].astro, DocumentView.tsx) for an edit or admin
// link, so the text doesn't jump down when the toolbar arrives. No React here: the page imports it too.

/** The toolbar's padding, border and background. */
export const TOOLBAR_FRAME = "px-2 sm:px-4 py-1.5 sm:py-2 border-b border-line bg-canvas";
/** The height of its row: every button's. */
export const TOOLBAR_ROW = "h-11 sm:h-8";
