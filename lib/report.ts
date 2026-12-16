// Reports from readers (migrations/0017_reports.sql). A reader with a view, comment or edit link
// reports a document; HIDE_AT different reporters who passed the Turnstile check hide it from every
// link but its admin link, until mdshare reviews it (scripts/reports.mjs). The API route is
// src/pages/api/d/[id]/report.ts.
import { nanoid } from "nanoid";
import { sha256Hex } from "./hash.ts";
import { authorize } from "./authorize.ts";
import { checkDurableRateLimit, rateLimitResponse } from "./rate-limit.ts";
import { readJson, clientIp } from "./request.ts";
import { verifyTurnstile, TURNSTILE_HEADER } from "./turnstile.ts";

import { REPORT_REASONS, NOTE_MAX, type ReportReason } from "./report-reasons.ts";

export { REPORT_REASONS, NOTE_MAX, type ReportReason };
export const HIDE_AT = 3;
/** Reports one IP may send a day, across all documents. */
export const REPORTS_PER_DAY = 20;

export interface Report {
  reason: ReportReason;
  note: string | null;
}

/** A report's body: a known reason and an optional note. */
export function parseReport(body: unknown): Report | { error: string } {
  const { reason, note } = (body ?? {}) as { reason?: unknown; note?: unknown };
  if (!REPORT_REASONS.includes(reason as ReportReason)) {
    return { error: `reason must be one of: ${REPORT_REASONS.join(", ")}` };
  }
  if (note !== undefined && note !== null && typeof note !== "string") return { error: "note must be text" };
  const text = (note ?? "").trim();
  if (text.length > NOTE_MAX) return { error: `note can be at most ${NOTE_MAX} characters` };
  return { reason: reason as ReportReason, note: text || null };
}

/** Who reported, as a hash of the IP salted with the document: one person counts once per document. */
export function reporterId(documentId: string, ip: string, salt: string | undefined): Promise<string> {
  return sha256Hex(`report:${salt ?? ""}:${documentId}:${ip}`);
}

/**
 * Saves a report (a second one from the same reporter is ignored) and hides the document once
 * HIDE_AT verified reporters have reported it. One round trip; true when the document is hidden.
 */
export async function fileReport(
  db: D1Database,
  r: Report & { documentId: string; reporter: string; verified: boolean }
): Promise<{ hidden: boolean }> {
  const now = new Date().toISOString();
  const [, , state] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO reports (id, document_id, reporter, reason, note, verified, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(nanoid(16), r.documentId, r.reporter, r.reason, r.note, r.verified ? 1 : 0, now),
    db
      .prepare(
        `UPDATE documents SET hidden_at = ?
         WHERE id = ? AND hidden_at IS NULL
           AND (SELECT COUNT(*) FROM reports WHERE document_id = ? AND verified = 1) >= ?`
      )
      .bind(now, r.documentId, r.documentId, HIDE_AT),
    db.prepare("SELECT hidden_at FROM documents WHERE id = ?").bind(r.documentId),
  ]);
  const row = (state.results as { hidden_at: string | null }[])[0];
  return { hidden: !!row?.hidden_at };
}

/**
 * POST /api/d/[id]/report?key=…: a view, comment or edit link reports its document. Body
 * {reason, note?}; the browser's Turnstile token in X-Turnstile-Token. 201 {reported: true},
 * whether or not the report hid the document, so a reporter learns nothing about other reports.
 */
export async function reportRequest(
  db: D1Database,
  request: Request,
  id: string,
  opts: { secret: string | undefined; salt: string | undefined; fetcher?: typeof fetch }
): Promise<Response> {
  const ip = clientIp(request);
  const limit = await checkDurableRateLimit(db, ip, "report-daily", { max: REPORTS_PER_DAY, windowSec: 86400 }, opts.salt);
  if (!limit.allowed) return rateLimitResponse(limit);

  const access = await authorize(db, request, id, "view");
  if (access instanceof Response) return access;
  if (access.permission === "admin") {
    return Response.json({ error: "This is the admin link: delete the document instead of reporting it." }, { status: 400 });
  }

  const body = await readJson(request);
  if (body instanceof Response) return body;
  const report = parseReport(body);
  if ("error" in report) return Response.json(report, { status: 400 });

  const check = await verifyTurnstile(request.headers.get(TURNSTILE_HEADER), opts.secret, ip, opts.fetcher);
  await fileReport(db, {
    ...report,
    documentId: access.documentId,
    reporter: await reporterId(access.documentId, ip, opts.salt),
    verified: check === "pass",
  });
  return Response.json({ reported: true }, { status: 201 });
}
