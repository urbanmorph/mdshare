import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import type { Node as PMNode } from "@tiptap/pm/model";

// Column alignment in markdown tables (| :--- | :---: | ---: |). tiptap-markdown drops it: its
// cells have no alignment, and its table always writes ---. Here a cell keeps the text-align that
// markdown-it gives it, and the table writes tiptap-markdown's own markdown with the alignment
// put back into the delimiter row. A table written as HTML (merged cells) keeps it in the style.

type Align = "left" | "center" | "right" | null;

const alignAttribute = {
  align: {
    default: null as Align,
    parseHTML: (el: HTMLElement): Align => (["left", "center", "right"].includes(el.style.textAlign) ? (el.style.textAlign as Align) : null),
    renderHTML: (attrs: { align: Align }) => (attrs.align ? { style: `text-align: ${attrs.align}` } : {}),
  },
};

export const AlignedTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...alignAttribute };
  },
});

export const AlignedTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...alignAttribute };
  },
});

const MARKER: Record<Exclude<Align, null>, string> = { left: ":---", center: ":---:", right: "---:" };

/** The delimiter row with each column's alignment, from the header cells. */
export function delimiterRow(aligns: Align[]): string {
  return `| ${aligns.map((a) => (a ? MARKER[a] : "---")).join(" | ")} |`;
}

type State = { out: string };
type Serialize = (state: State, node: PMNode, parent: PMNode) => void;
type MarkdownStorage = { serializer: { serializeNode(ext: { name: string; storage: object; options: object }): Serialize } };

export const AlignedTable = Table.extend({
  addStorage() {
    return {
      markdown: {
        serialize(this: { editor: { storage: { markdown: MarkdownStorage } } }, state: State, node: PMNode, parent: PMNode) {
          // tiptap-markdown's own table serializer: asked for a "table" with no markdown of its own
          const base = this.editor.storage.markdown.serializer.serializeNode({ name: "table", storage: {}, options: {} });
          const start = state.out.length;
          base(state, node, parent);
          const aligns: Align[] = [];
          node.firstChild?.forEach((cell) => void aligns.push(cell.attrs.align ?? null));
          if (aligns.every((a) => a === null)) return;
          const plain = delimiterRow(aligns.map(() => null));
          const at = state.out.indexOf(plain, start);
          if (at >= 0) state.out = state.out.slice(0, at) + delimiterRow(aligns) + state.out.slice(at + plain.length);
        },
      },
    };
  },
});
