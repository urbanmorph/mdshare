import { apiUrl } from "../../lib/api-url.ts";

/** A document's share-link list (GET) and where new links are made (POST). */
export const linksUrl = (documentId: string, adminKey: string) =>
  apiUrl(`/api/d/${encodeURIComponent(documentId)}/links`, adminKey);

/** One share link, by id (not its token), for PATCH (revoke, re-activate) and DELETE. */
export const linkUrl = (link: { id: string }, adminKey: string) =>
  apiUrl(`/api/links/${encodeURIComponent(link.id)}`, adminKey);

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** After a create from the site: one view link to share, or null when it can't be made (refused,
 *  offline, an odd reply). The document exists either way, so this never throws and never retries. */
export async function makeViewLink(documentId: string, adminKey: string, fetcher: Fetch = fetch): Promise<string | null> {
  try {
    const res = await fetcher(linksUrl(documentId, adminKey), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permission: "view", label: "shared-from-site" }),
    });
    if (res.status !== 201) return null;
    const { url } = (await res.json()) as { url?: unknown };
    return typeof url === "string" && url ? url : null;
  } catch {
    return null;
  }
}
