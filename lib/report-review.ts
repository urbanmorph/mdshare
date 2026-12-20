// The SQL behind scripts/reports.mjs, the review of reported documents (lib/report.ts).
// Document ids are checked against their shape, so nothing else reaches the SQL.

import { ROOM_ID } from "./room.ts";

type ReviewCommand = "list" | "show" | "delete" | "restore";

const ID = ROOM_ID; // a document id has the same shape as a room id

export function reviewSql(command: ReviewCommand, id?: string): string {
  if (command === "list") {
    return `SELECT d.id, d.title, d.source, d.hidden_at, COUNT(r.id) AS reports, SUM(r.verified) AS verified,
      GROUP_CONCAT(DISTINCT r.reason) AS reasons, MAX(r.created_at) AS last_report
      FROM reports r JOIN documents d ON d.id = r.document_id
      GROUP BY d.id ORDER BY d.hidden_at IS NULL, last_report DESC`;
  }
  if (!["show", "delete", "restore"].includes(command)) throw new Error(`Unknown command: ${command}`);
  if (!id || !ID.test(id)) throw new Error(`Not a document id: ${id}`);
  // delete and restore say first whether the document exists: wrangler doesn't always report changes
  const found = `SELECT COUNT(*) AS found FROM documents WHERE id = '${id}';\n`;
  switch (command) {
    case "show":
      return `SELECT id, title, source, created_at, updated_at, hidden_at, content FROM documents WHERE id = '${id}';
SELECT reason, note, verified, created_at FROM reports WHERE document_id = '${id}' ORDER BY created_at`;
    case "delete":
      // its links, comments, versions and reports go with it (ON DELETE CASCADE)
      return `${found}DELETE FROM documents WHERE id = '${id}'`;
    case "restore":
      return `${found}UPDATE documents SET hidden_at = NULL WHERE id = '${id}';
DELETE FROM reports WHERE document_id = '${id}'`;
  }
}
