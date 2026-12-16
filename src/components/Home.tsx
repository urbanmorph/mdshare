import { useState, useRef, useCallback, useEffect, useSyncExternalStore } from "react";
import { BUTTON_TONE } from "../../lib/button-tones";
import { ageText } from "../../lib/sqlite-date";
import { copyTone } from "../../lib/copy-text";
import { Spinner } from "../../components/ui/spinner";
import { getRecentDocsSnapshot, getServerRecentDocs, subscribeRecentDocs } from "../../lib/recent-docs";
import { RecentSync } from "./RecentSync";
import { apiUrl } from "../../lib/api-url";
import { PermissionBadge } from "../../components/ui/badge";
import { responseError } from "../../lib/response-error";
import { useCopy } from "../../lib/use-copy";
import { compactCount } from "../../lib/compact-count";
import { prepareTurnstile, turnstileToken } from "../../lib/turnstile-client";
import { TURNSTILE_HEADER } from "../../lib/turnstile-header";

// The Turnstile check on a create (lib/turnstile.ts): a header with the token, or none. It refuses
// nothing yet, so it waits at most 3 seconds.
async function createCheck(): Promise<Record<string, string>> {
  const token = await turnstileToken("create", 3000);
  return token ? { [TURNSTILE_HEADER]: token } : {};
}

interface CreateResult {
  document_id: string;
  admin_key: string;
  admin_url: string;
  expires_at?: string;
}

// The message for a failed create: the server's reason, or plain words for a lost
// connection (fetch's TypeError) or an unreadable reply (SyntaxError).
const failureText = (err: unknown) =>
  err instanceof TypeError
    ? "Couldn't reach mdshare. Check your connection and try again."
    : err instanceof Error && !(err instanceof SyntaxError)
      ? err.message
      : "Couldn't create the document. Try again.";

export default function Home() {
  const [content, setContent] = useState("");
  const [result, setResult] = useState<CreateResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { copy, copied, label: copyLabel } = useCopy();
  const [isDragging, setIsDragging] = useState(false);
  const recentDocs = useSyncExternalStore(subscribeRecentDocs, getRecentDocsSnapshot, getServerRecentDocs);
  // Read once when the page starts: the ages of recent documents. The list comes from this
  // browser and shows only after the page starts, so the server never renders it.
  const [now] = useState(Date.now);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [stats, setStats] = useState<{ documents_created: number; documents_shared: number; comments_posted: number; collaborators: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/stats")
      .then(r => r.ok ? r.json() as Promise<{ documents_created: number; documents_shared: number; comments_posted: number; collaborators: number }> : null)
      .then(data => { if (data) setStats(data); })
      .catch(() => {});
  }, []);

  // Start the Turnstile check once the person starts using the page, not with it, so a create
  // doesn't wait for it.
  useEffect(() => {
    const prepare = () => prepareTurnstile("create");
    for (const type of ["pointerdown", "keydown", "focusin"]) window.addEventListener(type, prepare, { once: true });
    return () => {
      for (const type of ["pointerdown", "keydown", "focusin"]) window.removeEventListener(type, prepare);
    };
  }, []);

  // Reset transient state when the page is restored from bfcache (e.g. user
  // tapped "Start with a blank page", was navigated to the new doc, then
  // hit browser back — iOS Safari restores this page with loading still true).
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        setLoading(false);
        setError("");
      }
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  const handleBlank = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: {
          "Content-Type": "text/markdown",
          "X-Source": "blank",
          ...(await createCheck()),
        },
        body: "# Untitled\n\n",
      });
      if (!res.ok) throw new Error(await responseError(res, "Couldn't create the document"));
      const data: CreateResult = await res.json();
      window.location.href = `${data.admin_url}&new=1`;
    } catch (err) {
      setError(failureText(err));
      setLoading(false);
    }
  }, []);

  const handleCreate = useCallback(async () => {
    // The button is disabled while the box is empty, so there is always text here.
    const text = content.trim();

    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "text/markdown", ...(await createCheck()) },
        body: text,
      });

      if (!res.ok) throw new Error(await responseError(res, "Couldn't create the document"));

      const data: CreateResult = await res.json();
      setResult(data);
    } catch (err) {
      setError(failureText(err));
    } finally {
      setLoading(false);
    }
  }, [content]);

  const handleFile = useCallback(async (file: File) => {
    if (!file.name.match(/\.mdx?$/i)) {
      setError("Only .md and .mdx files are supported");
      return;
    }

    try {
      setContent(await file.text());
      setError("");
    } catch {
      setError("Couldn't read that file");
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files[0];
      if (file) handleFile(file);
    },
    [handleFile]
  );

  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) handleFile(file);
    },
    [handleFile]
  );

  if (result) {
    return (
      <div className="flex justify-center">
        <div className="w-full max-w-lg space-y-6">
          <div className="text-center">
            <h1 className="text-3xl font-bold text-fg-strong">Document created</h1>
          </div>

          <div className="bg-surface rounded-xl border border-line p-4 sm:p-6 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-muted uppercase tracking-wide mb-2">
                Admin link: your master key
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  readOnly
                  value={result.admin_url}
                  className="flex-1 bg-raised border border-line-strong rounded-lg px-3 py-2 text-sm font-mono text-fg-soft truncate"
                />
                <button
                  onClick={() => copy(result.admin_url, "url")}
                  className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors min-w-[72px] ${copyTone(copied("url") ? "copied" : "idle")}`}
                >
                  {copyLabel("url", "Copy")}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-muted uppercase tracking-wide mb-2">
                Admin key
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  readOnly
                  value={result.admin_key}
                  className="flex-1 bg-raised border border-line-strong rounded-lg px-3 py-2 text-sm font-mono text-fg-soft truncate"
                />
                <button
                  onClick={() => copy(result.admin_key, "key")}
                  className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors min-w-[72px] ${copyTone(copied("key") ? "copied" : "idle", "bg-raised-hover hover:bg-raised-active text-fg-soft")}`}
                >
                  {copyLabel("key", "Copy")}
                </button>
              </div>
            </div>

            <p className="text-[11px] text-muted text-center">
              Bookmark the admin link. The admin key is also under Share links in your document.
            </p>

            {result.expires_at && (
              <p className="text-[11px] text-muted text-center">
                Document expires {new Date(result.expires_at).toLocaleDateString()}
              </p>
            )}

            <a
              href={result.admin_url}
              className={`block w-full text-center py-3 font-medium rounded-lg transition-colors ${BUTTON_TONE.primary}`}
            >
              Open document
            </a>
          </div>

          <button
            onClick={() => {
              setResult(null);
              setContent("");
            }}
            className="block mx-auto text-sm text-muted hover:text-fg-soft transition-colors"
          >
            Create another
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-2xl mx-auto flex flex-col gap-6">
      <div className="text-center">
        <h1 className="text-4xl sm:text-5xl font-bold tracking-tight text-balance text-fg-strong">Share markdown. Get a link.</h1>
        <p className="mt-3 mx-auto max-w-xl text-base sm:text-lg leading-relaxed text-muted">
          No account, free. Anyone with the link can read, comment or edit. Use it from Claude, ChatGPT, Codex,
          Antigravity and other AI apps, and let your agent talk to someone else&apos;s in{" "}
          <a href="/agent-rooms" className="text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors">agent rooms</a>.
        </p>
      </div>

      {/* Paste or drop */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`flex flex-col gap-3 rounded-2xl border-2 border-dashed bg-surface p-4 sm:p-5 transition-colors ${
          isDragging ? "border-accent-line bg-accent-line/5" : "border-line-strong"
        }`}
      >
        <label htmlFor="markdown-input" className="text-sm font-medium text-muted">
          Paste markdown, or drop a .md file (up to 10 MB)
        </label>
        <textarea
          id="markdown-input"
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setError("");
          }}
          placeholder={"# My document\n\nPaste your markdown here…"}
          rows={8}
          className="w-full bg-canvas border border-line rounded-xl p-4 text-sm font-mono text-fg-soft placeholder-faint resize-y focus:outline-none focus:border-accent-line transition-colors"
        />
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`min-h-11 px-4 rounded-xl text-sm transition-colors ${BUTTON_TONE.secondary}`}
          >
            Choose a .md file
          </button>
          <span className="hidden sm:block sm:flex-1" />
          <button
            type="button"
            onClick={handleBlank}
            disabled={loading}
            className={`min-h-11 px-4 rounded-xl text-sm disabled:opacity-50 transition-colors ${BUTTON_TONE.secondary}`}
          >
            Start with a blank page
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={loading || !content.trim()}
            aria-describedby={content.trim() ? undefined : "create-hint"}
            className={`min-h-11 px-5 rounded-xl disabled:bg-raised disabled:text-muted text-sm font-medium transition-colors ${BUTTON_TONE.primary}`}
          >
            {loading ? <Spinner context="upload" /> : "Create share links"}
          </button>
        </div>
        {!content.trim() && (
          <p id="create-hint" className="m-0 text-xs text-muted">
            Paste or drop markdown first.
          </p>
        )}
      </div>
      {/* End of the box */}
      {/* Outside the box's buttons: the file input is opened by "Choose a .md file". */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.mdx"
        onChange={handleFileInput}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
      />

      {error && <p className="text-sm text-danger text-center">{error}</p>}

      {recentDocs.length > 0 && (
        <div className="mt-4 pt-4 border-t border-line-subtle">
          <h2 className="text-xs font-normal text-muted mb-2">Recent documents</h2>
          <div className="space-y-1">
            {(showAllRecent ? recentDocs : recentDocs.slice(0, 5)).map((doc) => (
              <a
                key={`${doc.id}-${doc.key}`}
                href={apiUrl(`/d/${encodeURIComponent(doc.id)}`, doc.key)}
                className="tap flex items-center justify-between px-3 py-2 rounded-lg bg-surface/50 hover:bg-raised/50 transition-colors group"
              >
                <span className="min-w-0 flex flex-col">
                  <span className="text-sm text-fg-soft group-hover:text-fg-strong truncate">{doc.title}</span>
                  <span className="text-xs text-muted">opened {ageText(now - doc.visitedAt)}</span>
                </span>
                <PermissionBadge permission={doc.permission} className="ml-2" />
              </a>
            ))}
          </div>
          {recentDocs.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllRecent((v) => !v)}
              className="tap text-sm font-medium text-accent hover:text-accent-hover transition-colors"
            >
              {showAllRecent ? "Show fewer" : `Show all ${recentDocs.length}`}
            </button>
          )}
        </div>
      )}
      <div className={recentDocs.length > 0 ? "" : "pt-4 border-t border-line-subtle"}>
        <RecentSync hasDocs={recentDocs.length > 0} />
      </div>

      {stats && (stats.documents_created >= 10 || stats.comments_posted >= 10 || stats.collaborators >= 10) && (
        <p className="text-center text-sm text-muted tracking-wide">
          {stats.documents_created >= 10 && (
            <><span className="text-fg-soft font-semibold">{compactCount(stats.documents_created)}</span> documents</>
          )}
          {stats.comments_posted >= 10 && (
            <>{stats.documents_created >= 10 && <span className="text-ghost mx-1" aria-hidden="true">&middot;</span>}<span className="text-fg-soft font-semibold">{compactCount(stats.comments_posted)}</span> comments</>
          )}
          {stats.collaborators >= 10 && (
            <>{(stats.documents_created >= 10 || stats.comments_posted >= 10) && <span className="text-ghost mx-1" aria-hidden="true">&middot;</span>}<span className="text-fg-soft font-semibold">{compactCount(stats.collaborators)}</span> collaborators</>
          )}
        </p>
      )}
    </div>
  );
}
