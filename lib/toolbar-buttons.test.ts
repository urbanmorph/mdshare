import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
const { toolbarButtons } = await import("./focus-keys.ts");
after(() => GlobalRegistrator.unregister());

// The keyboard-shortcuts dialog opens inside the toolbar. Its buttons must not join the toolbar's
// arrow-key order: arrows pressed in the dialog moved focus to Bold behind it, and the toolbar's
// tab stop logic took the dialog's Close button out of the Tab order.
test("the toolbar's buttons leave out those of a dialog opened inside it", () => {
  document.body.innerHTML = `<div role="toolbar"><button>Bold</button><button>?</button>
    <div role="dialog"><button>Close</button></div></div>`;
  const names = toolbarButtons(document.querySelector("[role=toolbar]")).map((b) => b.textContent);
  assert.deepEqual(names, ["Bold", "?"]);
});

test("the toolbar ignores keys pressed outside its own buttons", () => {
  const src = readFileSync(new URL("../components/editor/toolbar.tsx", import.meta.url), "utf8");
  assert.match(src, /const at = list\.indexOf\(e\.target as HTMLButtonElement\);\s*if \(at < 0\) return;/);
  assert.doesNotMatch(src, /const buttonsIn =/, "one helper, in lib/focus-keys.ts");
});
