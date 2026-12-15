import type { Permission } from "./tokens";

const BADGE: Record<Permission, string> = {
  admin: "bg-perm-admin-tint/50 text-perm-admin-soft",
  edit: "bg-perm-edit-tint/50 text-perm-edit-soft",
  comment: "bg-perm-comment-tint/50 text-perm-comment-soft",
  view: "bg-raised text-muted",
};

/** Tailwind classes for a small permission badge (recent documents, link list). */
export function permissionBadgeClass(permission: Permission | string): string {
  return BADGE[permission as Permission] ?? BADGE.view;
}
