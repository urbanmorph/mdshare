import { useState, useRef, useCallback, useEffect, useSyncExternalStore } from "react";
import { Spinner } from "../../components/ui/spinner";
import { getRecentDocsSnapshot, getServerRecentDocs, subscribeRecentDocs } from "../../lib/recent-docs";
import { RecentSync } from "./RecentSync";
import { apiUrl } from "../../lib/api-url";
import { permissionBadgeClass } from "../../lib/permission-style";
import { responseError } from "../../lib/response-error";
import { useCopy } from "../../lib/use-copy";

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
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [stats, setStats] = useState<{ documents_created: number; documents_shared: number; comments_posted: number; collaborators: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/stats")
      .then(r => r.ok ? r.json() as Promise<{ documents_created: number; documents_shared: number; comments_posted: number; collaborators: number }> : null)
      .then(data => { if (data) setStats(data); })
      .catch(() => {});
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
    const text = content.trim();
    if (!text) {
      setError("Paste or drop some markdown first");
      return;
    }

    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "text/markdown" },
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
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-lg space-y-6">
          <div className="text-center">
            <h1 className="text-3xl font-bold text-fg-strong">
              md<span className="text-accent">share</span>
            </h1>
            <p className="mt-2 text-sm text-success">
              Document created successfully
            </p>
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
                  className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors min-w-[72px] ${
                    copied("url")
                      ? "bg-success-fill text-success-ink"
                      : "bg-accent-fill hover:bg-accent-fill-hover text-on-accent"
                  }`}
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
                  className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors min-w-[72px] ${
                    copied("key")
                      ? "bg-success-fill text-success-ink"
                      : "bg-raised-hover hover:bg-raised-active text-fg-soft"
                  }`}
                >
                  {copyLabel("key", "Copy")}
                </button>
              </div>
            </div>

            <p className="text-[11px] text-muted text-center">
              You can find these again under Share links in your document.
            </p>

            {result.expires_at && (
              <p className="text-[11px] text-muted text-center">
                Document expires {new Date(result.expires_at).toLocaleDateString()}
              </p>
            )}

            <a
              href={result.admin_url}
              className="block w-full text-center py-3 bg-accent-fill hover:bg-accent-fill-hover text-on-accent font-medium rounded-lg transition-colors"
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
      </main>
    );
  }

  return (
    <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-2xl space-y-6">
        <div className="text-center">
          <p className="text-3xl sm:text-4xl font-bold text-fg-strong">
            md<span className="text-accent">share</span>
          </p>
          <h1 className="mt-2 text-fg-soft text-base font-normal">
            Share markdown as a link anyone can comment on and edit. No account, free.
          </h1>
          <p className="mt-1 text-sm text-muted">
            Use mdshare from Claude, ChatGPT, Codex, Cursor and other AI apps.
          </p>
          <p className="mt-1 text-sm text-muted">
            Let your AI agent talk to someone else&apos;s: <a href="/agent-rooms" className="text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors">agent rooms</a>.
          </p>
          {stats && (stats.documents_created >= 10 || stats.comments_posted >= 10 || stats.collaborators >= 10) && (
            <p className="mt-4 text-sm text-muted tracking-wide">
              {stats.documents_created >= 10 && (
                <><span className="text-fg-soft font-semibold">{Intl.NumberFormat("en", { notation: "compact" }).format(stats.documents_created)}</span> documents</>
              )}
              {stats.comments_posted >= 10 && (
                <>{stats.documents_created >= 10 && <span className="text-ghost mx-1" aria-hidden="true">&middot;</span>}<span className="text-fg-soft font-semibold">{Intl.NumberFormat("en", { notation: "compact" }).format(stats.comments_posted)}</span> comments</>
              )}
              {stats.collaborators >= 10 && (
                <>{(stats.documents_created >= 10 || stats.comments_posted >= 10) && <span className="text-ghost mx-1" aria-hidden="true">&middot;</span>}<span className="text-fg-soft font-semibold">{Intl.NumberFormat("en", { notation: "compact" }).format(stats.collaborators)}</span> collaborators</>
              )}
            </p>
          )}
          <nav aria-label="mdshare pages" className="mt-3 flex items-center justify-center flex-wrap gap-x-4 gap-y-1 max-w-xl mx-auto">
            <a
              href="/about"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors touch-manipulation"
            >
              What is mdshare?
            </a>
            <a
              href="/docs"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors"
            >
              API Docs
            </a>
            <a
              href="/share-markdown-with-ai"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors"
            >
              Use with AI
            </a>
            <a
              href="/convert-and-share-markdown"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors"
            >
              Convert PDF/DOCX
            </a>

            <a
              href="/install-mdshare-plugin"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors"
            >
              Plugins
            </a>
            <a
              href="/docs#vscode"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors"
            >
              VS Code plugin
            </a>
            <a
              href="/docs#obsidian"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors"
            >
              Obsidian plugin
            </a>
            <a
              href="/agent-rooms"
              className="inline-block py-0.5 text-sm text-accent hover:text-accent-hover underline underline-offset-2 decoration-accent/40 hover:decoration-accent-hover/70 transition-colors"
            >
              Agent rooms
            </a>
          </nav>
        </div>

        {/* Drop zone */}
        <button
          type="button"
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`block w-full border-2 border-dashed rounded-xl p-8 sm:p-12 text-center cursor-pointer transition-colors ${
            isDragging
              ? "border-accent-line bg-accent-line/5"
              : "border-line-strong hover:border-line-active"
          }`}
        >
          <span aria-hidden="true" className="block text-3xl mb-3 text-muted">+</span>
          <span className="block text-fg-soft">
            Drop a .md file here, or click to browse
          </span>
          <span className="block text-xs text-muted mt-1">
            Max 10MB &middot; Markdown only
          </span>
        </button>
        {/* Outside the button: a button can't hold a form control. */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".md,.mdx"
          onChange={handleFileInput}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />

        <div className="text-center text-xs text-muted">
          or paste your markdown below
        </div>

        {/* Paste area */}
        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setError("");
          }}
          placeholder={"# My Document\n\nPaste your markdown here…"}
          aria-label="Markdown to share"
          rows={8}
          className="w-full bg-surface border border-line rounded-xl p-4 text-sm font-mono text-fg-soft placeholder-faint resize-y focus:outline-none focus:border-accent-line transition-colors"
        />

        {error && (
          <p className="text-sm text-danger text-center">{error}</p>
        )}

        <button
          onClick={handleCreate}
          disabled={loading || !content.trim()}
          className="w-full py-3 bg-accent-fill hover:bg-accent-fill-hover disabled:bg-raised disabled:text-muted text-on-accent font-medium rounded-xl transition-colors"
        >
          {loading ? <Spinner context="upload" /> : "Create share links"}
        </button>

        <div className="flex items-center gap-3 text-[11px] text-muted">
          <div className="flex-1 h-px bg-surface" />
          <span>or</span>
          <div className="flex-1 h-px bg-surface" />
        </div>

        <button
          onClick={handleBlank}
          disabled={loading}
          className="w-full py-3 bg-transparent border border-line hover:border-line-hover hover:bg-surface disabled:opacity-50 text-fg-soft font-medium rounded-xl transition-colors"
        >
          Start with a blank page →
        </button>

        <p className="text-center text-[11px] text-muted pt-2">
          <a href="/privacy" className="hover:text-fg-soft transition-colors">Privacy</a>
        </p>

        {recentDocs.length > 0 && (
          <div className="mt-4 pt-4 border-t border-line-subtle">
            <p className="text-xs text-muted mb-2">Recent documents</p>
            <div className="space-y-1">
              {(showAllRecent ? recentDocs : recentDocs.slice(0, 5)).map((doc) => (
                <a
                  key={`${doc.id}-${doc.key}`}
                  href={apiUrl(`/d/${encodeURIComponent(doc.id)}`, doc.key)}
                  className="flex items-center justify-between px-3 py-2 rounded-lg bg-surface/50 hover:bg-raised/50 transition-colors group"
                >
                  <span className="text-sm text-fg-soft group-hover:text-fg-strong truncate">
                    {doc.title}
                  </span>
                  <span className={`text-[11px] px-1.5 py-0.5 rounded uppercase font-semibold shrink-0 ml-2 ${permissionBadgeClass(doc.permission)}`}>
                    {doc.permission}
                  </span>
                </a>
              ))}
            </div>
            {recentDocs.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllRecent((v) => !v)}
                className="mt-2 min-h-6 text-xs text-muted hover:text-fg-soft transition-colors"
              >
                {showAllRecent ? "Show fewer" : `Show all ${recentDocs.length}`}
              </button>
            )}
          </div>
        )}
        <div className={recentDocs.length > 0 ? "" : "mt-4 pt-4 border-t border-line-subtle"}>
          <RecentSync hasDocs={recentDocs.length > 0} />
        </div>

      </div>
    </main>
  );
}
