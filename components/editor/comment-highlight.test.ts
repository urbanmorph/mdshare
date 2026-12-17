// A live bug (17 Dec 2026): with an edit or admin link, a document showed its text, then went blank.
// Tiptap 3.35 empties an editor's extension storage when the editor is destroyed, and React can destroy
// and recreate the editor while the page loads. setCommentAnchors then wrote to storage that was gone,
// threw "Cannot set properties of undefined (setting 'anchors')", and React tore down the whole page.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
after(() => GlobalRegistrator.unregister());

const { Editor } = await import("@tiptap/core");
const { default: StarterKit } = await import("@tiptap/starter-kit");
const { CommentHighlight, setCommentAnchors } = await import("./comment-highlight.ts");

const make = () => new Editor({ extensions: [StarterKit, CommentHighlight], content: "<p>Hello world</p>" });

test("setting comment anchors on a destroyed editor does nothing, instead of crashing the page", () => {
  const editor = make();
  editor.destroy();
  assert.doesNotThrow(() => setCommentAnchors(editor, [{ id: "c1", anchorText: "world" } as never], null));
});

test("on a live editor, the anchors are stored for the highlight plugin", () => {
  const editor = make();
  setCommentAnchors(editor, [], "c1");
  const storage = (editor.storage as unknown as { commentHighlight: { activeCommentId: string | null } }).commentHighlight;
  assert.equal(storage.activeCommentId, "c1");
  editor.destroy();
});
