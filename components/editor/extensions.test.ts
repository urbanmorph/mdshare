import { test, after } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Tiptap needs a DOM; register one before loading the editor modules.
GlobalRegistrator.register();
const { Editor } = await import("@tiptap/core");
const { editorExtensions, getMarkdown } = await import("./extensions.ts");

let editor: InstanceType<typeof Editor> | undefined;

// The editor saves whatever this returns, so anything it drops is deleted from the document.
function roundTrip(markdown: string): string {
  editor?.destroy();
  editor = new Editor({ extensions: editorExtensions({ editable: true }), content: markdown });
  return getMarkdown(editor);
}

after(async () => {
  editor?.destroy();
  await GlobalRegistrator.unregister();
});

test("keeps an image on its own line", () => {
  const md = "Before\n\n![chart](https://example.com/a.png)\n\nAfter";
  assert.equal(roundTrip(md), md);
});

test("keeps an image inside a paragraph", () => {
  const md = "Inline ![x](https://example.com/b.png) text";
  assert.equal(roundTrip(md), md);
});

test("keeps an image title", () => {
  const md = '![alt](https://example.com/c.png "Title")';
  assert.equal(roundTrip(md), md);
});

test("still round-trips links, tables and code", () => {
  const md = [
    "[mdshare](https://mdshare.live)",
    "",
    "| a | b |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "```js",
    "const x = 1;",
    "```",
  ].join("\n");
  assert.equal(roundTrip(md), md);
});

// The toolbar's "Insert image" button: asks for a URL (and an optional description), inserts a linked image.
const { promptForImage } = await import("./toolbar-state.ts");

function withPrompts(answers: (string | null)[], run: () => void) {
  const real = globalThis.prompt;
  const asked: string[] = [];
  globalThis.prompt = ((q: string) => (asked.push(q), answers.shift() ?? null)) as typeof prompt;
  try {
    run();
  } finally {
    globalThis.prompt = real;
  }
  return asked;
}

function editorWith(markdown: string) {
  editor?.destroy();
  editor = new Editor({ extensions: editorExtensions({ editable: true }), content: markdown });
  editor.commands.focus("end");
  return editor;
}

test("insert image: a URL and description become ![description](url) in the saved markdown", () => {
  const e = editorWith("Before");
  const asked = withPrompts(["https://example.com/chart.png", "Sales chart"], () => promptForImage(e as never));
  assert.equal(asked.length, 2);
  assert.equal(getMarkdown(e), "Before![Sales chart](https://example.com/chart.png)");
});

test("insert image: the description is optional", () => {
  const e = editorWith("");
  withPrompts(["https://example.com/a.png", ""], () => promptForImage(e as never));
  assert.equal(getMarkdown(e), "![](https://example.com/a.png)");
});

test("insert image: cancelling, or a URL that isn't http(s), inserts nothing", () => {
  for (const url of [null, "", "javascript:alert(1)", "data:image/png;base64,AAAA", "not a url", "file:///etc/passwd"]) {
    const e = editorWith("Text");
    withPrompts([url, "x"], () => promptForImage(e as never));
    assert.equal(getMarkdown(e), "Text", `url ${url}`);
  }
});

test("insert image: cancelling the description inserts nothing", () => {
  const e = editorWith("Text");
  withPrompts(["https://example.com/a.png", null], () => promptForImage(e as never));
  assert.equal(getMarkdown(e), "Text");
});

test("insert image: a mistyped URL is asked again, with a hint", () => {
  const e = editorWith("");
  const asked = withPrompts(["example.com/a.png", "https://example.com/a.png", "A"], () => promptForImage(e as never));
  assert.match(asked[1], /isn't an https:\/\/ address/);
  assert.equal(getMarkdown(e), "![A](https://example.com/a.png)");
});

test("insert image: http is asked again for https (the site only loads https images)", () => {
  const e = editorWith("");
  const asked = withPrompts(["http://example.com/a.png", "https://example.com/a.png", "A"], () => promptForImage(e as never));
  assert.equal(asked.length, 3);
  assert.equal(getMarkdown(e), "![A](https://example.com/a.png)");
});

test("insert image: selected text is kept; the image goes after it", () => {
  const e = editorWith("Sales chart");
  e.commands.setTextSelection({ from: 1, to: 12 });
  withPrompts(["https://example.com/a.png", "A"], () => promptForImage(e as never));
  assert.equal(getMarkdown(e), "Sales chart![A](https://example.com/a.png)");
});

test("editor: an image that can't show is a box saying why; the markdown is unchanged", () => {
  const e = editorWith("Before ![x](./local.png) after");
  const box = e.view.dom.querySelector(".image-missing");
  assert.match(box?.textContent ?? "", /^Image not shown: “x”\. It points to a file on the uploader's computer/);
  assert.equal(e.view.dom.querySelector("img[src='./local.png']"), null);
  assert.equal(getMarkdown(e), "Before ![x](./local.png) after");
});

test("editor: a web image is still an image", () => {
  const e = editorWith("![x](https://example.com/a.png)");
  assert.ok(e.view.dom.querySelector("img[src='https://example.com/a.png']"));
  assert.equal(e.view.dom.querySelector(".image-missing"), null);
});

test("editor: an unchanged image isn't rebuilt (no reload or flicker when a highlight changes nearby)", async () => {
  const { imageNodeView } = await import("./image-box.ts");
  const type = {};
  const node = (src: string) => ({ type, attrs: { src, alt: "x", title: null } });
  const v = imageNodeView(node("https://example.com/a.png") as never);
  const img = v.dom.firstChild;
  assert.equal(v.update(node("https://example.com/a.png") as never), true);
  assert.equal(v.dom.firstChild, img, "same attrs: same element");
  v.update(node("./b.png") as never);
  assert.equal((v.dom.firstChild as HTMLElement).className, "image-missing", "changed attrs: re-rendered");
  assert.equal(v.update({ type: {}, attrs: {} } as never), false, "another node type: not ours");
});

test("keeps a table's column alignment", () => {
  const md = "| Left | Centre | Right | Plain |\n| :--- | :---: | ---: | --- |\n| a | b | c | d |\n\nAfter";
  assert.equal(roundTrip(md), md);
});

test("a table with no alignment still writes plain ---", () => {
  const md = "| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter";
  assert.equal(roundTrip(md), md);
});

test("opening a document never counts as an edit; typing does (no save on open)", async () => {
  const { isPersonEdit } = await import("./debounced-save.ts");
  for (const md of ["Text\n\n- one\n- two", "| a | b |\n| --- | --- |\n| 1 | 2 |", "```js\nconst a = 1;\n```"]) {
    editor?.destroy();
    let edits = 0, updates = 0;
    editor = new Editor({ extensions: editorExtensions({ editable: true }), content: md });
    editor.on("update", (e) => {
      updates++;
      if (isPersonEdit(e)) edits++;
    });
    // what the browser does after mounting: focus, then let appended transactions run
    editor.commands.focus("end");
    editor.view.dispatch(editor.state.tr);
    // the trap is real: TrailingNode appends a paragraph and Tiptap reports an update
    assert.equal(updates, 1, "Tiptap reports an update on open");
    assert.equal(edits, 0, `opening ${JSON.stringify(md.slice(0, 12))} counted as an edit`);
    editor.commands.insertContentAt(1, "x");
    assert.equal(edits, 1, "typing is an edit");
  }
});
