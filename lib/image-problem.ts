// Why an image in a document can't show, in words for the reader. mdshare stores text, so an image
// shows only as a link to one already online (https). The view and the editor show this instead of
// the browser's broken-image icon.

const COMPUTER_PATH = /^\/(Users|home|tmp|private|var|mnt|Volumes|root|opt|etc)\//i;

/** The reason an image with this src can't show, or null if it can (https or protocol-relative). */
export function imageProblem(src: string | null | undefined): string | null {
  const s = (src ?? "").trim();
  if (/^(https:)?\/\/[^/]/i.test(s)) return null;
  // a path on this site (/favicon.svg) loads from mdshare.live; a home or system folder is a computer's
  if (s.startsWith("/") && !s.startsWith("//") && !COMPUTER_PATH.test(s)) return null;
  if (s === "" || s === "#") return "mdshare doesn't store images, so an image shows only as a link to one already online.";
  if (/^http:\/\//i.test(s)) return "It uses an insecure http:// link, which this page blocks; it needs an https:// link.";
  return `It points to a file on the uploader's computer (${s}), which readers can't open.`;
}

/** The reason for a web image that didn't load (gone, moved, or its site refused). */
export function loadFailure(src: string): string {
  try {
    return `It couldn't be loaded from ${new URL(src.startsWith("//") ? `https:${src}` : src).host}.`;
  } catch {
    return "It couldn't be loaded.";
  }
}

/** The box's text: the image's description, if it has one, then why it isn't shown. */
export function missingText(alt: string, reason: string): string {
  const a = alt.trim();
  return a ? `Image not shown: “${a}”. ${reason}` : `Image not shown. ${reason}`;
}
