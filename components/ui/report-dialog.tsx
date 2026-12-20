import { useEffect, useId, useState } from "react";
import { useDialog } from "../../lib/use-dialog";
import { apiUrl } from "../../lib/api-url";
import { REPORT_REASONS, REASON_LABELS, NOTE_MAX, type ReportReason } from "../../lib/report-reasons";
import { prepareTurnstile, turnstileToken } from "../../lib/turnstile-client";
import { responseError } from "../../lib/response-error";
import { TURNSTILE_HEADER } from "../../lib/turnstile-header";

type State = "idle" | "sending" | "done" | "error";

/** Report this document (lib/report.ts). Loaded only when a reader opens it from the More menu. */
export default function ReportDialog({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const noteId = useId();
  const dialog = useDialog<HTMLDivElement>(true, onClose);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState("");
  const [state, setState] = useState<State>("idle");
  const [error, setError] = useState("");

  // the check runs while the reader chooses a reason
  useEffect(() => prepareTurnstile("report"), []);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason) return;
    setState("sending");
    try {
      const page = new URL(window.location.href);
      const id = page.pathname.split("/")[2];
      const key = page.searchParams.get("key") ?? "";
      const token = await turnstileToken("report", 8000);
      const res = await fetch(apiUrl(`/api/d/${encodeURIComponent(id)}/report`, key), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { [TURNSTILE_HEADER]: token } : {}) },
        body: JSON.stringify({ reason, note }),
      });
      if (!res.ok) throw new Error(await responseError(res, "Couldn't send the report"));
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the report");
      setState("error");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="fixed inset-0 bg-scrim/50" />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative bg-canvas border border-line rounded-xl max-w-sm w-full p-5 shadow-2xl focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="text-sm font-semibold text-fg mb-4">Report this document</h2>
        {state === "done" ? (
          <>
            <p role="status" className="text-sm text-fg-soft mb-5">Thanks. We'll review it.</p>
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className="tap rounded-lg bg-raised hover:bg-raised-hover px-3 py-1.5 text-sm text-fg-soft">
                Close
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={send}>
            <fieldset className="mb-4">
              <legend className="text-xs text-muted mb-2">Why are you reporting it?</legend>
              {REPORT_REASONS.map((r) => (
                <label key={r} className="flex min-h-9 items-center gap-2 text-sm text-fg-soft">
                  <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} />
                  {REASON_LABELS[r]}
                </label>
              ))}
            </fieldset>
            <label htmlFor={noteId} className="block text-xs text-muted mb-1">Anything we should know? (optional)</label>
            <textarea
              id={noteId}
              value={note}
              maxLength={NOTE_MAX}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-lg border border-line bg-surface p-2 text-sm text-fg-soft mb-3"
            />
            <p className="text-xs text-muted mb-4">mdshare will read this document to review it. We don't learn who you are.</p>
            {state === "error" && <p role="alert" className="text-xs text-danger mb-3">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className="tap rounded-lg bg-raised hover:bg-raised-hover px-3 py-1.5 text-sm text-fg-soft">
                Cancel
              </button>
              <button
                type="submit"
                disabled={!reason || state === "sending"}
                className="tap rounded-lg bg-accent-fill px-3 py-1.5 text-sm text-on-accent disabled:opacity-50"
              >
                {state === "sending" ? "Sending…" : "Report"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
