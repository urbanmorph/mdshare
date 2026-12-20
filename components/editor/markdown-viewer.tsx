import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { boxFailedImages } from "./image-box";
import { firstRender, loadOnce, needsParser, type Rendered } from "./viewer-state";

// The parser (unified, remark, rehype, highlight.js) loads only when this tab must render the
// markdown itself: the document changed while open, or the server didn't render it.
const loadParser = loadOnce(() => import("./markdown-html").then((m) => m.markdownToHtml));

interface MarkdownViewerProps {
  content: string;
  /** HTML the server rendered for `initialContent`, so the first view needs no parser. */
  initialHtml?: string | null;
  initialContent?: string;
}

export function MarkdownViewer({ content, initialHtml, initialContent }: MarkdownViewerProps) {
  const [rendered, setRendered] = useState<Rendered>(() => firstRender(initialHtml, initialContent));
  useEffect(() => {
    if (!needsParser(rendered, content)) return;
    let current = true;
    loadParser()
      .then((render) => current && setRendered({ content, html: render(content) }))
      .catch(() => {
        // the parser didn't load: the old HTML stays, and the next change tries again
      });
    return () => {
      current = false;
    };
  }, [content, rendered]);

  // Until the new HTML is ready, the old one stays on screen.
  const html = rendered?.html ?? null;
  const body = useRef<HTMLDivElement>(null);
  // a web image that doesn't load says why, instead of the browser's broken-image icon
  useLayoutEffect(() => (body.current ? boxFailedImages(body.current) : undefined), [html]);

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">
        {rendered === null ? null : html === null ? (
          // Rendering failed: show the source as plain text, never as HTML.
          <pre dir="auto" className="doc-prose whitespace-pre-wrap">{content}</pre>
        ) : (
          <div ref={body} dir="auto" className="doc-prose" dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </div>
    </div>
  );
}
