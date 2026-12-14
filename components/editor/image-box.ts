import { imageProblem, loadFailure, missingText } from "../../lib/image-problem.ts";

/** The "Image not shown" box: a span whose words are set as text, so a description can't add HTML. */
export function missingBox(alt: string, reason: string): HTMLSpanElement {
  const box = document.createElement("span");
  box.className = "image-missing";
  box.textContent = missingText(alt, reason);
  return box;
}

/**
 * Replaces images under root that fail to load with the box (error events don't bubble, so this
 * listens in the capture phase). Attach it as the HTML goes in (useLayoutEffect): a load error is a
 * later task, so none is missed. Returns a function that stops listening.
 */
export function boxFailedImages(root: HTMLElement): () => void {
  const onError = (e: Event) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    img.replaceWith(missingBox(img.alt, loadFailure(img.src) /* resolved, so a site path names its site */));
  };
  root.addEventListener("error", onError, true);
  return () => root.removeEventListener("error", onError, true);
}

type ImageNode = { type: unknown; attrs: Record<string, unknown> };

/**
 * The editor's view of an image node: the image, or the box saying why it can't show. Display
 * only; the markdown keeps the image as written. An update with the same attributes (a highlight
 * changing nearby) keeps the element, so the image doesn't reload or flicker.
 */
export function imageNodeView(node: ImageNode) {
  const dom = document.createElement("span");
  dom.className = "image-node";
  let shown = "";
  const render = (attrs: Record<string, unknown>) => {
    const src = String(attrs.src ?? "");
    const alt = String(attrs.alt ?? "");
    const title = attrs.title ? String(attrs.title) : "";
    const key = JSON.stringify([src, alt, title]);
    if (key === shown) return;
    shown = key;
    const reason = imageProblem(src);
    if (reason) return dom.replaceChildren(missingBox(alt, reason));
    const img = document.createElement("img");
    img.src = src;
    img.alt = alt;
    if (title) img.title = title;
    img.addEventListener("error", () => img.replaceWith(missingBox(alt, loadFailure(img.src))), { once: true });
    dom.replaceChildren(img);
  };
  render(node.attrs);
  return {
    dom,
    update: (next: ImageNode) => {
      if (next.type !== node.type) return false;
      render(next.attrs);
      return true;
    },
    ignoreMutation: () => true, // its insides are display only
  };
}
