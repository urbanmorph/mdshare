import { useState, useCallback, useEffect, useEffectEvent, useMemo, lazy, Suspense } from "react";
import { Spinner } from "../../components/ui/spinner";
import { MarkdownViewer } from "../../components/editor/markdown-viewer";
import type { DocumentRow } from "../../lib/db-types";
import type { Permission } from "../../lib/tokens";
import type { CommentAnchor } from "../../components/editor/comment-highlight";
import { useDocumentSync } from "../../lib/use-document-sync";
import { useDisplayName } from "../../lib/use-display-name";
import { saveRecentDoc } from "../../lib/recent-docs";
import { syncRecentSoon } from "../../lib/recent-sync";
import { useUnreadCount, seedLastSeenIfMissing, pruneLastSeen } from "../../lib/lastseen";
import { safeGet, safeSet, safeRemove } from "../../lib/storage";
import { initialPanel, openCommentCount } from "../../lib/panel-state";
import { useWideScreen } from "../../lib/use-wide-screen";
import { downloadMarkdown } from "../../lib/download-markdown";
import { countWords } from "../../lib/words";
import { expiryNotice } from "../../lib/expiry-notice";
import { useDialog } from "../../lib/use-dialog";
import { switchLightDark } from "../../lib/color-mode";
import { DocumentHeader, NewDocBanner, ConflictBanner, AccessEndedBanner, StatusBar, type Panel } from "./DocumentParts";
import { TOOLBAR_FRAME, TOOLBAR_ROW } from "../../components/editor/toolbar-frame";

// The editor is most of the page's JavaScript; view-only readers never download it.
const TiptapEditor = lazy(() => import("../../components/editor/tiptap-editor").then(m => ({ default: m.TiptapEditor })));
const CommentSidebar = lazy(() => import("../../components/editor/comment-sidebar").then(m => ({ default: m.CommentSidebar })));
const LinkManager = lazy(() => import("../../components/ui/link-manager").then(m => ({ default: m.LinkManager })));

interface DocumentViewProps {
  document: DocumentRow;
  permission: Permission;
  tokenKey: string;
  /** This link's own expiry, or null (the document's is on `document`). */
  linkExpiresAt?: string | null;
  /** The document's HTML, rendered by the server (null for a very large document). */
  initialHtml?: string | null;
}

/** Whether this page was opened from "create", which adds ?new=1 to the admin link. */
const isNewDocUrl = () => new URLSearchParams(window.location.search).get("new") === "1";

export function DocumentView({ document: doc, permission, tokenKey, linkExpiresAt = null, initialHtml }: DocumentViewProps) {
  const editable = permission === "admin" || permission === "edit";
  // Commenters and editors get the Tiptap editor; view-only readers get the plain viewer.
  const canComment = editable || permission === "comment";
  const { name: displayName, setName: setDisplayName } = useDisplayName();

  const wide = useWideScreen();
  const [openPanel, setOpenPanel] = useState<Panel | null>(() =>
    initialPanel({ isNew: isNewDocUrl(), saved: safeGet("openPanel"), isAdmin: permission === "admin", canComment, wide }),
  );
  // Focus moves into a panel opened from its button. On a phone the panel is a drawer over the
  // document, so it is a modal: Tab stays in it and Escape closes it. Beside the document on a
  // wide screen, Escape closes it only from inside it.
  const panel = useDialog<HTMLDivElement>(openPanel !== null, () => setOpenPanel(null), { trap: !wide });
  useEffect(() => {
    if (openPanel) safeSet("openPanel", openPanel);
    else safeRemove("openPanel");
  }, [openPanel]);
  const togglePanel = useCallback((panel: Panel) => {
    setOpenPanel((prev) => (prev === panel ? null : panel));
  }, []);

  const [showNewBanner, setShowNewBanner] = useState(isNewDocUrl);
  // Drop ?new=1 so a reload or a bookmark doesn't show the banner again.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("new")) return;
    url.searchParams.delete("new");
    window.history.replaceState(window.history.state, "", url);
  }, []);

  const [pendingAnchor, setPendingAnchor] = useState<{ text: string; start: number; end: number } | null>(null);
  const handleRequestComment = useCallback((text: string, start: number, end: number) => {
    setPendingAnchor({ text, start, end });
    setOpenPanel("comments");
  }, []);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);

  const sync = useDocumentSync({
    documentId: doc.id,
    tokenKey,
    initialContent: doc.content,
    initialHash: doc.content_hash,
    usesEditor: canComment,
    displayName,
  });
  const { liveContent, comments } = sync;

  const currentTitle = useMemo(() => {
    const m = liveContent.match(/^#\s+(.+)$/m);
    return (m ? m[1].trim() : doc.title) || "Untitled";
  }, [liveContent, doc.title]);
  const wordCount = useMemo(() => countWords(liveContent), [liveContent]);

  // Days left, for every reader: the clock moves on while the page stays open, and a new expiry set
  // in Share links shows at once.
  const [docExpiresAt, setDocExpiresAt] = useState(doc.expires_at);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 10 * 60_000);
    return () => clearInterval(id);
  }, []);
  const expiry = useMemo(() => expiryNotice(docExpiresAt, linkExpiresAt, now), [docExpiresAt, linkExpiresAt, now]);

  useEffect(() => {
    saveRecentDoc({ id: doc.id, title: currentTitle, key: tokenKey, permission });
  }, [doc.id, currentTitle, tokenKey, permission]);

  // Once per document opened (not per title keystroke): send the visit to the
  // user's other devices if they turned sync on.
  useEffect(() => {
    syncRecentSoon();
  }, [doc.id, tokenKey]);

  // Seed lastseen on first visit so the badge doesn't claim everything is
  // unread on a doc you've never opened. Prune oldest entries to keep
  // localStorage bounded.
  useEffect(() => {
    seedLastSeenIfMissing(doc.id);
    pruneLastSeen();
  }, [doc.id]);

  const { unreadCount, markSeen } = useUnreadCount(doc.id, comments);

  // Advance lastseen when the comments panel is open AND the tab is visible
  // — that's when the user has a chance to actually see the comments.
  // Re-fires whenever new comments arrive while watching.
  useEffect(() => {
    if (openPanel !== "comments") return;
    const advanceIfVisible = () => {
      if (document.visibilityState === "visible") markSeen();
    };
    advanceIfVisible();
    document.addEventListener("visibilitychange", advanceIfVisible);
    return () => document.removeEventListener("visibilitychange", advanceIfVisible);
  }, [openPanel, comments, markSeen]);

  const commentAnchors: CommentAnchor[] = useMemo(
    () =>
      comments
        .filter((c) => c.anchor_text && !c.resolved)
        .map((c) => ({
          id: c.id,
          anchorText: c.anchor_text!,
          anchorStart: c.anchor_start ?? undefined,
          anchorEnd: c.anchor_end ?? undefined,
        })),
    [comments]
  );

  // Page shortcuts. Cmd+S and Cmd+K belong to the editor.
  const onShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (e.shiftKey && key === "j") {
      e.preventDefault();
      switchLightDark();
    } else if (key === "\\") {
      e.preventDefault();
      if (canComment) togglePanel("comments");
    } else if (key === "l" && permission === "admin") {
      e.preventDefault();
      togglePanel("links");
    } else if (key === "d") {
      e.preventDefault();
      downloadMarkdown(liveContent, currentTitle);
    }
  });
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onShortcut(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // the document as read-only text: the view-only page, and what editors see while the editor loads
  const reader = <MarkdownViewer content={liveContent} initialHtml={initialHtml ?? undefined} initialContent={doc.content} />;
  // the toolbar's box, empty, while the editor loads: the text then stays where the editor puts it
  const toolbarSpace = <div aria-hidden="true" className={TOOLBAR_FRAME}><div className={TOOLBAR_ROW} /></div>;

  return (
    <div className="flex flex-col h-dvh">
      <DocumentHeader
        title={currentTitle}
        content={liveContent}
        permission={permission}
        canComment={canComment}
        others={sync.others}
        commentCount={openCommentCount(comments)}
        unreadCount={unreadCount}
        openPanel={openPanel}
        onTogglePanel={togglePanel}
        expiry={expiry}
      />

      {showNewBanner && <NewDocBanner onDismiss={() => setShowNewBanner(false)} />}
      {sync.accessEnded && <AccessEndedBanner />}
      {sync.conflictDraft !== null && <ConflictBanner draft={sync.conflictDraft} onDismiss={sync.dismissConflict} />}

      {/* Main content area */}
      <main className="flex flex-1 min-h-0 overflow-hidden relative">
        {/* Editor — always rendered, flex-1 */}
        <div className="flex flex-col flex-1 min-h-0 min-w-0 editor-area">
          {canComment ? (
            // The text shows at once in the viewer while the editor loads.
            <Suspense fallback={editable ? <>{toolbarSpace}{reader}</> : reader}>
              <TiptapEditor
                content={liveContent}
                contentRevision={sync.contentRevision}
                onContentApplied={sync.handleContentApplied}
                editable={editable}
                onUpdate={editable ? sync.save : undefined}
                commentAnchors={commentAnchors}
                activeCommentId={activeCommentId}
                isAdmin={permission === "admin"}
                onRequestComment={handleRequestComment}
              />
            </Suspense>
          ) : (
            reader
          )}
          <StatusBar
            saveStatus={sync.saveStatus}
            wsStatus={sync.wsStatus}
            wordCount={wordCount}
            displayName={displayName}
            onChangeName={canComment ? setDisplayName : undefined}
            hint={permission === "comment" ? "Select text to comment on it." : undefined}
            expiry={expiry}
            onDownload={() => downloadMarkdown(liveContent, currentTitle)}
          />
        </div>

        {/* Slide-over panel (comments or links) */}
        {/* Backdrop on mobile */}
        {openPanel && (
          <div
            className="fixed inset-0 bg-scrim/40 z-30 lg:hidden"
            onClick={() => setOpenPanel(null)}
          />
        )}

        {/* Panel container */}
        <div
          ref={panel}
          tabIndex={-1}
          role="complementary"
          inert={!openPanel}
          aria-label={openPanel === "links" ? "Share links" : "Comments"}
          className={`focus:outline-none 
            fixed right-0 top-0 bottom-0 z-40
            lg:relative lg:z-auto
            w-[85vw] sm:w-80 lg:w-80
            bg-canvas border-l border-line
            transform transition-transform duration-200 ease-out
            ${openPanel ? "translate-x-0" : "translate-x-full lg:hidden"}
            flex flex-col
          `}
        >
          {/* Panel header with close button */}
          {/* the panel's own heading names it; this bar only closes it */}
          <div className="flex items-center justify-end px-4 py-2 border-b border-line lg:hidden">
            <button
              onClick={() => setOpenPanel(null)}
              aria-label="Close panel"
              className="tap inline-flex items-center justify-center p-2.5 rounded-lg bg-raised hover:bg-raised-hover text-muted transition-colors touch-manipulation"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Panel content */}
          <div className="flex-1 min-h-0 overflow-hidden">
            {openPanel === "comments" && canComment && (
              <Suspense fallback={<div className="p-4"><Spinner context="panel-comments" /></div>}>
                <CommentSidebar
                  documentId={doc.id}
                  tokenKey={tokenKey}
                  canComment={canComment}
                  canResolve={editable}
                  pendingAnchor={pendingAnchor}
                  onClearSelection={() => setPendingAnchor(null)}
                  comments={comments}
                  onCommentsChange={sync.refreshComments}
                  activeCommentId={activeCommentId}
                  onActiveCommentChange={setActiveCommentId}
                  displayName={displayName}
                  onChangeDisplayName={setDisplayName}
                  onAfterOwnPost={markSeen}
                  onClosePanel={() => setOpenPanel(null)}
                />
              </Suspense>
            )}
            {openPanel === "links" && permission === "admin" && (
              <Suspense fallback={<div className="p-4"><Spinner context="panel-links" /></div>}>
                <LinkManager documentId={doc.id} adminKey={tokenKey} documentExpiresAt={docExpiresAt} onDocumentExpiryChange={setDocExpiresAt} />
              </Suspense>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
