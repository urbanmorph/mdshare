import type { ReactNode } from "react";

/** A heading in the document's side panel (Comments, Share links and their sections): one style. */
export function PanelHeading({ as: Heading = "h2", className = "", children }: { as?: "h2" | "h3"; className?: string; children: ReactNode }) {
  return <Heading className={`text-xs font-semibold uppercase tracking-wider text-muted ${className}`}>{children}</Heading>;
}
