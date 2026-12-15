import type { ReactNode } from "react";
import type { Permission } from "../../lib/tokens";

// The one badge of the interface. Its tones use the colour tokens (src/styles/globals.css), so they
// follow light and dark; theme-modes.test.ts checks each tone's contrast in both modes.

const TONES = {
  solid: "bg-accent-fill text-on-accent border-accent-fill",
  tint: "bg-accent-tint text-accent border-accent-tint-line",
  outline: "bg-transparent text-accent border-accent-tint-line",
  neutral: "bg-transparent text-muted border-line",
  success: "bg-transparent text-success border-success-line",
  warn: "bg-warn-strong text-on-inverse border-warn-strong",
  inverse: "bg-inverse text-on-inverse border-inverse",
} as const;

export type BadgeTone = keyof typeof TONES;

const SHAPES = {
  /** A word: a permission, "Resolved". */
  label: "rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
  /** A number on a button: the comment count. */
  count: "min-w-[18px] h-[18px] justify-center rounded-full px-1 text-[10px] font-bold",
} as const;

interface BadgeProps {
  tone?: BadgeTone;
  shape?: keyof typeof SHAPES;
  title?: string;
  className?: string;
  children: ReactNode;
}

export function Badge({ tone = "neutral", shape = "label", title, className = "", children }: BadgeProps) {
  return (
    <span title={title} className={`inline-flex shrink-0 items-center border ${SHAPES[shape]} ${TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

/** More orange, more power: admin solid, edit tint, comment outline, view neutral. */
const PERMISSION_TONE: Record<Permission, BadgeTone> = {
  admin: "solid",
  edit: "tint",
  comment: "outline",
  view: "neutral",
};

const PERMISSION_LABEL: Record<Permission, string> = { admin: "Admin", edit: "Edit", comment: "Comment", view: "View" };

/** A link's permission. Unknown values (old saved data) show as View. */
export function PermissionBadge({ permission, className }: { permission: Permission | string; className?: string }) {
  const p = (permission in PERMISSION_TONE ? permission : "view") as Permission;
  return (
    <Badge tone={PERMISSION_TONE[p]} className={className}>
      {PERMISSION_LABEL[p]}
    </Badge>
  );
}
