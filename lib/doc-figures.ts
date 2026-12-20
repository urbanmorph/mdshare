// The row of figures under the paste box on /new (src/components/Home.tsx): the documents half of the
// home page's strip, in more depth. Same short labels; the look is FACT_COMPACT_* in lib/text-styles.ts.
import { compactCount } from "./compact-count.ts";

const FIGURES = [
  ["documents_created", "documents created"],
  ["documents_shared", "links shared"],
  ["comments_posted", "comments made"],
  ["collaborators", "collaborators"],
] as const;

export type DocFigure = { figure: string; label: string };
type DocStats = Partial<Record<(typeof FIGURES)[number][0], unknown>>;

/** The figures to show, in order. Under 10 a number says nothing yet, so it is left out; with none
 *  left, the row is not shown. */
export function docFigures(stats: DocStats): DocFigure[] {
  return FIGURES.flatMap(([key, label]) => {
    const n = stats[key];
    return typeof n === "number" && Number.isFinite(n) && n >= 10 ? [{ figure: compactCount(n), label }] : [];
  });
}
