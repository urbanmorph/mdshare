/** Who saved a document last. rowid breaks a tie within one second (created_at has 1 s resolution). */
export async function lastEdit(db: D1Database, documentId: string) {
  return db
    .prepare(
      `SELECT edited_by, edited_via, created_at FROM versions
       WHERE document_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
    )
    .bind(documentId)
    .first<{ edited_by: string | null; edited_via: string | null; created_at: string }>();
}
