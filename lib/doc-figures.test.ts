// The row of figures under the paste box on /new (src/components/Home.tsx): the documents half of the
// home page's strip, in more depth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { docFigures } from "./doc-figures.ts";

const LIVE = { documents_created: 4248, documents_shared: 2528, comments_posted: 581, collaborators: 74 };

test("four figures, in order, with the short labels", () => {
  assert.deepEqual(docFigures(LIVE), [
    { figure: "4.2K", label: "documents created" },
    { figure: "2.5K", label: "links shared" },
    { figure: "581", label: "comments made" },
    { figure: "74", label: "collaborators" },
  ]);
});

test("a figure under 10 is left out: the number says nothing yet", () => {
  assert.deepEqual(docFigures({ ...LIVE, documents_shared: 9, collaborators: 3 }).map((f) => f.label), ["documents created", "comments made"]);
  assert.deepEqual(docFigures({ ...LIVE, collaborators: 10 }).at(-1), { figure: "10", label: "collaborators" }, "10 or more shows");
  assert.deepEqual(docFigures({ documents_created: 0, documents_shared: 1, comments_posted: 2, collaborators: 9 }), [], "nothing to show: no row");
});

test("an answer missing a field, or with an odd one, leaves that figure out", () => {
  assert.deepEqual(docFigures({ documents_created: 4248 }).map((f) => f.label), ["documents created"]);
  assert.deepEqual(docFigures({ documents_created: "4248", comments_posted: Number.NaN, collaborators: null }), []);
});
