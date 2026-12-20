// What MarkdownViewer shows, as plain functions so they can be tested without React.

/** The markdown on screen and its HTML (null when rendering failed: the source shows as text). */
export type Rendered = { content: string; html: string | null } | null;

/** The first view: the server's HTML for the text it rendered, or nothing until the parser runs. */
export function firstRender(initialHtml: string | null | undefined, initialContent: string | undefined): Rendered {
  return initialHtml !== undefined && initialContent !== undefined ? { content: initialContent, html: initialHtml } : null;
}

/** Whether the parser must load: the text on screen isn't the text the reader has now. */
export function needsParser(rendered: Rendered, content: string): boolean {
  return rendered?.content !== content;
}

/** Loads once and shares the load with every caller while it runs. A failed load is forgotten, so
 *  the next call tries again (a chunk can fail offline, or just after a deploy). */
export function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () =>
    (pending ??= load().catch((err: unknown) => {
      pending = null;
      throw err;
    }));
}
