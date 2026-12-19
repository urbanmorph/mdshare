import { useState } from "react";
import { DocumentMenu } from "../../components/ui/document-menu";
import { Badge, PermissionBadge } from "../../components/ui/badge";
import { commentsLabel } from "../../lib/lastseen";
import { presenceText } from "../../lib/presence-text";
import { writeClipboard } from "../../lib/copy-text";
import type { Permission } from "../../lib/tokens";
import { panelButton } from "../../lib/button-tones";
import { statusTone, type SaveStatus } from "../../lib/save-status";
import type { WSStatus } from "../../lib/use-document-ws";
import type { ExpiryNotice } from "../../lib/expiry-notice";

// The document page's header, banners and status bar. State lives in DocumentView.

export type Panel = "comments" | "links";

export function DocumentHeader({
  title,
  content,
  permission,
  canComment,
  others,
  commentCount,
  unreadCount,
  openPanel,
  onTogglePanel,
  expiry,
}: {
  title: string;
  content: string;
  permission: Permission;
  canComment: boolean;
  /** Who else is here (the poll's `others`). */
  others: { names: string[]; count: number };
  commentCount: number;
  unreadCount: number;
  openPanel: Panel | null;
  onTogglePanel: (panel: Panel) => void;
  /** When the document, or this link, stops working (lib/expiry-notice.ts), or null. */
  expiry: ExpiryNotice | null;
}) {
  const here = presenceText(others);
  return (
    <header className="flex items-center justify-between px-3 sm:px-6 py-2.5 sm:py-3.5 border-b border-line bg-canvas gap-2">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <a href="/" className="tap inline-flex items-center text-[19px] font-semibold tracking-[-0.02em] text-fg-strong shrink-0">
          md<span className="text-accent">share</span>
        </a>
        <span className="text-ghost hidden sm:inline" aria-hidden="true">/</span>
        <span className="min-w-0 text-[15px] text-fg truncate">{title}</span>
        {here && (
          <span className="hidden sm:flex items-center gap-1.5 text-[11px] text-fg-soft shrink-0" title={others.names.join(", ")}>
            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
            {here}
          </span>
        )}
        <PermissionBadge permission={permission} />
      </div>
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {canComment && (
          <button onClick={() => onTogglePanel("comments")} className={`relative ${panelButton(openPanel === "comments")}`} title="Comments" aria-label={commentsLabel(commentCount, unreadCount)} aria-expanded={openPanel === "comments"}>
            <svg className="w-4 h-4 sm:hidden" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z" />
            </svg>
            <span className="hidden sm:inline">Comments</span>
            {commentCount > 0 && (
              <Badge
                shape="count"
                tone={unreadCount > 0 ? "warn" : openPanel === "comments" ? "inverse" : "solid"}
                className="absolute -top-1 -right-1"
                title={unreadCount > 0 ? `${unreadCount} new since you last looked` : undefined}
              >
                {unreadCount > 0 ? unreadCount : commentCount}
              </Badge>
            )}
          </button>
        )}
        {permission === "admin" && (
          <button onClick={() => onTogglePanel("links")} className={panelButton(openPanel === "links")} title="Share links" aria-label="Share links" aria-expanded={openPanel === "links"}>
            <svg className="w-4 h-4 sm:hidden" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
            </svg>
            <span className="hidden sm:inline">Links</span>
          </button>
        )}
        <DocumentMenu content={content} title={title} permission={permission} expiry={expiry} onOpenLinks={() => openPanel !== "links" && onTogglePanel("links")} />
      </div>
    </header>
  );
}

export function NewDocBanner({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="flex items-start gap-3 px-3 sm:px-5 py-2.5 bg-accent-tint/40 border-b border-accent-tint-strong/60 text-xs sm:text-sm text-accent-ink">
      <svg className="w-4 h-4 mt-0.5 shrink-0 text-accent-hover" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M12 20a8 8 0 100-16 8 8 0 000 16z" />
      </svg>
      <div className="flex-1 leading-relaxed">
        <span className="font-semibold">This page is your admin link. Bookmark it.</span>{" "}
        <span className="text-accent-soft/80">
          Edit the <span className="font-mono">Untitled</span> heading below to rename it. Your admin key is under Share links.
        </span>
      </div>
      <button onClick={onDismiss} aria-label="Dismiss" className="tap inline-flex items-center justify-center shrink-0 text-accent-hover hover:text-fg-strong transition-colors px-1">
        ×
      </button>
    </div>
  );
}

/** The key no longer opens this document: revoked, deleted or expired. Shown instead of failing quietly. */
export function AccessEndedBanner() {
  return (
    <div role="alert" className="px-3 sm:px-5 py-2.5 bg-surface border-b border-line-strong text-xs sm:text-sm text-fg">
      <span className="font-semibold">This link no longer opens the document.</span>{" "}
      <span className="text-muted">It was revoked, or the document was deleted or has expired. Nothing you change here will be saved; copy anything you need.</span>
    </div>
  );
}

export function ConflictBanner({ draft, onDismiss }: { draft: string; onDismiss: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-2 px-3 sm:px-5 py-2.5 bg-warn-tint/40 border-b border-warn-tint-strong/60 text-xs sm:text-sm text-warn-ink">
      <div className="flex items-start gap-3">
        <div className="flex-1 leading-relaxed">
          <span className="font-semibold">This document changed while you were editing.</span>{" "}
          <span className="text-warn-softer/80">
            The newer version is now loaded. Your last edit was not saved. It is in the box below: copy what you need back into the document.
          </span>
        </div>
        <button
          onClick={() => {
            // The text stays selectable in the box below if the clipboard is blocked.
            void writeClipboard(draft);
          }}
          className="shrink-0 px-2 py-1 rounded bg-warn-tint-hover/60 hover:bg-warn-tint-active/60 text-warn-ink-strong transition-colors"
        >
          Copy my edit
        </button>
        <button onClick={onDismiss} aria-label="Dismiss" className="tap inline-flex items-center justify-center shrink-0 text-warn-soft hover:text-fg-strong transition-colors px-1">
          ×
        </button>
      </div>
      <textarea
        readOnly
        value={draft}
        aria-label="Your unsaved edit"
        className="w-full h-28 p-2 rounded bg-canvas border border-warn-tint-strong/60 text-fg font-mono text-xs"
      />
    </div>
  );
}

const TONE_DOT = { ok: "bg-success", busy: "bg-caution", error: "bg-danger" } as const;

export function StatusBar({
  saveStatus,
  wsStatus,
  wordCount,
  displayName,
  onChangeName,
  hint,
  expiry,
  onDownload,
}: {
  saveStatus: SaveStatus;
  wsStatus: WSStatus;
  wordCount: number;
  displayName: string;
  /** Leave out where the reader can't comment or edit: a name is used only there. */
  onChangeName?: (name: string) => void;
  /** One line for this reader, such as how to comment. */
  hint?: string;
  /** When the document, or this link, stops working, or null. Soon, it offers a copy. */
  expiry?: ExpiryNotice | null;
  /** Downloads the markdown, as the More menu's "Download markdown" does. */
  onDownload?: () => void;
}) {
  return (
    <div className="flex items-center justify-between px-3 sm:px-6 py-2 border-t border-line text-[13px] text-fg-soft bg-canvas gap-2">
      <span className="flex items-center gap-3 shrink-0">
        <span className="flex items-center gap-1.5">
          <span className={`inline-block w-1.5 h-1.5 rounded-full ${TONE_DOT[statusTone(saveStatus)]}`} />
          {saveStatus}
        </span>
        {wsStatus === "live" ? (
          <span className="hidden sm:flex items-center gap-1 text-muted" title="Live. Changes from others appear as they happen.">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-success" />
            Live
          </span>
        ) : wsStatus === "ended" ? (
          <span className="flex items-center gap-1 text-muted" title="This link no longer gives access: it was revoked, or the document was deleted or has expired.">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-faint" />
            Access ended
          </span>
        ) : wsStatus === "connecting" ? (
          <span className="hidden sm:flex items-center gap-1 text-muted" title="Connecting to live updates…">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-subtle animate-pulse" />
            Connecting…
          </span>
        ) : (
          <span
            className="flex items-center gap-1 text-warn"
            title="Connection lost. Reconnecting."
          >
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-warn animate-pulse" />
            Reconnecting…
          </span>
        )}
      </span>
      {/* the hint takes only space left over, so on a phone it gives way before the notice is cut */}
      {hint && <span className="min-w-0 flex-1 truncate text-center text-muted">{hint}</span>}
      <span className="flex min-w-0 items-center gap-3">
        {expiry && (
          <span className={`flex min-w-0 items-center gap-2 ${expiry.soon ? "text-accent" : "text-muted"}`}>
            {/* fewer words on a phone, so the days stay visible beside the other controls */}
            <span className="truncate sm:hidden">{expiry.short}</span>
            <span className="hidden truncate sm:inline">{expiry.text}</span>
            {expiry.soon && onDownload && (
              <button
                type="button"
                onClick={onDownload}
                className="tap inline-flex shrink-0 items-center whitespace-nowrap underline underline-offset-2 text-accent hover:text-accent-hover"
              >
                <span className="sm:hidden">Download</span>
                <span className="hidden sm:inline">Download a copy</span>
              </button>
            )}
          </span>
        )}
        <span className="hidden sm:inline shrink-0 text-muted">{wordCount} words</span>
      </span>
      {onChangeName && <DisplayNameEditor name={displayName} onChangeName={onChangeName} />}
    </div>
  );
}

function DisplayNameEditor({ name, onChangeName }: { name: string; onChangeName: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);

  if (editing) {
    return (
      <span className="flex items-center gap-1 shrink-0">
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              onChangeName(draft);
              setEditing(false);
            }
            if (e.key === "Escape") {
              setDraft(name);
              setEditing(false);
            }
          }}
          onBlur={() => {
            onChangeName(draft);
            setEditing(false);
          }}
          className="bg-surface border border-line-strong rounded px-2 py-1 text-xs text-fg-strong w-28 sm:w-32 focus:outline-none focus:border-accent-line touch-manipulation"
          placeholder="Your name"
          aria-label="Your display name"
        />
      </span>
    );
  }

  return (
    <button
      onClick={() => {
        setDraft(name);
        setEditing(true);
      }}
      className="tap shrink-0 px-1 text-accent hover:text-accent-hover transition-colors truncate max-w-[120px] sm:max-w-[150px] text-xs"
      title="Change your display name"
    >
      {name === "Anonymous" ? "Set name" : name}
    </button>
  );
}
