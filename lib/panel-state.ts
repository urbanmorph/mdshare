// The side panel of a document (comments or Share links): which one is open when the page loads,
// and the comment count its button shows. Plain functions, so they are tested without React.

type PanelName = "comments" | "links";

/** The panel open when the page loads. On a wide screen it is a column beside the document, so
 *  the one you left open opens again. On a phone it is a drawer over the document: it opens only
 *  when you ask, except Share links for a document just made. */
export function initialPanel(o: { isNew: boolean; saved: string | null; isAdmin: boolean; canComment: boolean; wide: boolean }): PanelName | null {
  if (o.isNew && o.isAdmin) return "links";
  if (!o.wide) return null;
  if (o.saved === "links" && o.isAdmin) return "links";
  if (o.saved === "comments" && o.canComment) return "comments";
  return null;
}

/** Comments still open (not resolved): the panel's heading and the Comments button agree. */
export function openCommentCount(comments: { resolved: boolean | number }[]): number {
  return comments.filter((c) => !c.resolved).length;
}
