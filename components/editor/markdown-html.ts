import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeSanitize from "rehype-sanitize";
import { sanitizeSchema } from "../../lib/markdown-schema.ts";
import rehypeHighlight from "rehype-highlight";
import rehypeStringify from "rehype-stringify";
import type { Root, Element, ElementContent } from "hast";
import { imageProblem, missingText } from "../../lib/image-problem.ts";

/** Images that can't show become a box saying why (text only, so it's escaped like any text). */
function imagesThatCantShow() {
  const visit = (node: Root | Element) => {
    node.children.forEach((child, i) => {
      if (child.type !== "element") return;
      if (child.tagName === "img") {
        const reason = imageProblem(child.properties?.src as string | undefined);
        if (!reason) return;
        const box: ElementContent = {
          type: "element",
          tagName: "span",
          properties: { className: ["image-missing"] },
          children: [{ type: "text", value: missingText(String(child.properties?.alt ?? ""), reason) }],
        };
        node.children[i] = box;
      } else visit(child);
    });
  };
  return (tree: Root) => visit(tree);
}


const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype)
  // Only code blocks that name their language are highlighted; guessing is slow and often wrong.
  .use(rehypeHighlight, { detect: false })
  .use(rehypeSanitize, sanitizeSchema)
  .use(imagesThatCantShow) // after sanitizing: it adds only a span with text
  .use(rehypeStringify);

/** Sanitized HTML for the markdown, or null if it could not be rendered. */
export function markdownToHtml(content: string): string | null {
  try {
    return String(processor.processSync(content));
  } catch {
    return null;
  }
}
