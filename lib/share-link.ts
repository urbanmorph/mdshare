import type { Permission } from "./tokens";

// What "Share" in a document's More menu hands out. Never the admin key: an admin link gives full
// control (edit, revoke links, delete), so the menu opens the Share links panel instead. Other
// links share themselves, and the label says which permission goes with them.

const PREFIX: Record<Permission, string> = { admin: "adm_", edit: "edt_", comment: "cmt_", view: "viw_" };

/** The link to share for this page, or null when it must not be shared (an admin key). */
export function shareLinkFor(href: string, permission: Permission): string | null {
  if (permission === "admin") return null;
  const url = new URL(href);
  const key = url.searchParams.get("key");
  if (!key || !key.startsWith(PREFIX[permission])) return null;
  return `${url.origin}${url.pathname}?key=${encodeURIComponent(key)}`;
}

/** The menu item's name. */
export function shareLabelFor(permission: Permission): string {
  return permission === "admin" ? "Share links…" : `Share this ${permission} link`;
}
