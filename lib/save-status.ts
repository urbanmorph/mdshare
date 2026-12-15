/** What the status bar says about this tab's edits, and the colour of its dot. */
const TONE = {
  Ready: "ok",
  "Saving…": "busy",
  Saved: "ok",
  "No changes": "ok",
  Updated: "busy",
  "Not saved: check your connection": "error",
  "Not saved: this link can't edit now": "error",
  "Not saved: too many saves, wait a moment": "error",
  "Not saved: the server refused this text": "error",
  "Not saved: server error, try again": "error",
  "Not saved: newer version loaded": "error",
} as const;

export type SaveStatus = keyof typeof TONE;
export type StatusTone = (typeof TONE)[SaveStatus];

/** Green, yellow or red. */
export function statusTone(status: SaveStatus): StatusTone {
  return TONE[status];
}

/** Passing messages go back to "Ready" after a moment; errors stay until the next save. */
export function settlesToReady(status: SaveStatus): boolean {
  return status === "Saved" || status === "No changes" || status === "Updated";
}

/** What the status bar says when the server answers a save with an error code. */
export function refusedStatus(httpStatus: number): SaveStatus {
  if (httpStatus === 403 || httpStatus === 404 || httpStatus === 410) return "Not saved: this link can't edit now";
  if (httpStatus === 429) return "Not saved: too many saves, wait a moment";
  if (httpStatus >= 500) return "Not saved: server error, try again";
  return "Not saved: the server refused this text";
}
