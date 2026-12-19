
import { useState, useEffect, useRef } from "react";
import { PanelHeading } from "../ui/panel-heading";
import { mod } from "../ui/shortcuts-help";
import { openCommentCount } from "../../lib/panel-state";
import { BUTTON_TONE } from "../../lib/button-tones";
import { Spinner } from "@/components/ui/spinner";
import { Badge } from "@/components/ui/badge";
import { apiUrl } from "@/lib/api-url";
import { timeAgo } from "@/lib/sqlite-date";

export interface Comment {
  id: string;
  author_name: string;
  content: string;
  anchor_text: string | null;
  anchor_start: number | null;
  anchor_end: number | null;
  resolved: number;
  parent_id: string | null;
  created_at: string;
}

interface CommentSidebarProps {
  documentId: string;
  tokenKey: string;
  canComment: boolean;
  canResolve: boolean;
  pendingAnchor: { text: string; start: number; end: number } | null;
  onClearSelection: () => void;
  comments: Comment[];
  onCommentsChange: () => void;
  activeCommentId: string | null;
  onActiveCommentChange: (id: string | null) => void;
  displayName: string;
  onChangeDisplayName: (name: string) => void;
  onAfterOwnPost?: () => void;
  onClosePanel?: () => void;
}

export function CommentSidebar({
  documentId,
  tokenKey,
  canComment,
  canResolve,
  pendingAnchor,
  onClearSelection,
  comments,
  onCommentsChange,
  activeCommentId,
  onActiveCommentChange,
  displayName,
  onChangeDisplayName,
  onAfterOwnPost,
  onClosePanel,
}: CommentSidebarProps) {
  const selectedText = pendingAnchor?.text ?? "";
  // The key to post, for keyboards only: a phone posts with the button.
  const postKey = matchMedia("(pointer: fine)").matches ? ` (${mod}+Enter to post)` : "";
  const [newComment, setNewComment] = useState("");
  const [posting, setPosting] = useState(false);
  // A failed post, reply or resolve, shown under the form until the next attempt.
  const [error, setError] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  // The clock for "5m ago": read once, then each minute (reading it during render is impure).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const commentRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const prevSelectedTextRef = useRef("");

  useEffect(() => {
    if (selectedText && selectedText !== prevSelectedTextRef.current) {
      textareaRef.current?.focus();
    }
    prevSelectedTextRef.current = selectedText;
  }, [selectedText]);

  /** Send a comment request; true if it worked, otherwise shows `failure`. */
  const send = async (path: string, method: "POST" | "PATCH", body: object, failure: string) => {
    setError(null);
    try {
      const res = await fetch(apiUrl(path, tokenKey), {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        onCommentsChange();
        return true;
      }
    } catch {
      // offline or blocked; reported below
    }
    setError(failure);
    return false;
  };

  const toggleResolve = (commentId: string, currentlyResolved: boolean) =>
    send(`/api/comments/${commentId}`, "PATCH", { resolved: !currentlyResolved },
      currentlyResolved ? "Couldn't reopen the comment. Try again." : "Couldn't resolve the comment. Try again.");

  const unresolvedComments = comments.filter((c) => !c.resolved);
  const resolvedComments = comments.filter((c) => c.resolved);
  const displayComments = showResolved ? comments : unresolvedComments;

  // Listen for clicks on highlights in the editor
  useEffect(() => {
    const handler = (e: Event) => {
      const commentId = (e as CustomEvent).detail?.commentId;
      if (commentId) {
        onActiveCommentChange(commentId);
        // Scroll to the comment in the sidebar
        setTimeout(() => {
          commentRefs.current[commentId]?.scrollIntoView({
            behavior: "smooth",
            block: "center",
          });
        }, 50);
      }
    };
    window.addEventListener("comment-highlight-click", handler);
    return () => window.removeEventListener("comment-highlight-click", handler);
  }, [onActiveCommentChange]);

  const postReply = async (parentId: string) => {
    if (!replyText.trim()) return;
    setPosting(true);
    const ok = await send(`/api/d/${documentId}/comments`, "POST", {
      content: replyText,
      author_name: displayName,
      parent_id: parentId,
    }, "Couldn't send your reply. Try again.");
    setPosting(false);
    if (ok) {
      setReplyText("");
      setReplyingTo(null);
      onAfterOwnPost?.();
    }
  };

  const postComment = async () => {
    if (!newComment.trim()) return;
    setPosting(true);
    const ok = await send(`/api/d/${documentId}/comments`, "POST", {
      content: newComment,
      author_name: displayName,
      anchor_text: pendingAnchor?.text ?? null,
      anchor_start: pendingAnchor?.start ?? null,
      anchor_end: pendingAnchor?.end ?? null,
    }, "Couldn't post your comment. Try again.");
    setPosting(false);
    if (ok) {
      setNewComment("");
      onClearSelection();
      onAfterOwnPost?.();
    }
  };

  return (
    <div className="w-full bg-canvas p-4 overflow-y-auto flex flex-col h-full">
      <div className="flex items-center justify-between mb-4">
        <PanelHeading>Comments ({openCommentCount(comments)})</PanelHeading>
        {resolvedComments.length > 0 && (
          <button
            onClick={() => setShowResolved(!showResolved)}
            className="tap inline-flex items-center text-[11px] text-muted hover:text-fg-soft transition-colors"
          >
            {showResolved ? "Hide" : "Show"} resolved ({resolvedComments.length})
          </button>
        )}
      </div>

      {/* Add comment form — at the top so it stays visible above the keyboard on mobile */}
      {canComment && (
        <div className="border-b border-line pb-3 mb-3">
          {selectedText ? (
            <div className="flex items-start gap-1 mb-2">
              <div className="flex-1 text-[11px] text-accent italic border-l-2 border-accent-line pl-2">
                &ldquo;{selectedText.slice(0, 60)}
                {selectedText.length > 60 ? "..." : ""}&rdquo;
              </div>
              <button
                onClick={onClearSelection}
                className="tap inline-flex items-center justify-center text-muted hover:text-fg-soft text-xs shrink-0 px-1"
                title="Remove selection"
                aria-label="Remove the selected text"
              >
                &times;
              </button>
            </div>
          ) : (
            <p className="text-[11px] text-muted mb-2 italic">
              Select text to comment on it.
            </p>
          )}
          <p className="text-[11px] text-muted mb-2">
            Commenting as{" "}
            {displayName === "Anonymous" ? (
              <button
                onClick={() => {
                  const name = prompt("What's your name?");
                  if (name?.trim()) onChangeDisplayName(name.trim());
                }}
                className="text-accent hover:text-accent-hover underline underline-offset-2 transition-colors"
              >
                Anonymous (set your name)
              </button>
            ) : (
              <span className="text-fg-soft">{displayName}</span>
            )}
          </p>
          <textarea
            ref={textareaRef}
            value={newComment}
            onChange={(e) => setNewComment(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                if (newComment.trim() && !posting) postComment();
              }
            }}
            placeholder={
              selectedText
                ? `Comment on the selected text…${postKey}`
                : `Add a comment…${postKey}`
            }
            rows={3}
            className="w-full bg-surface border border-line rounded-lg px-3 py-2.5 text-sm text-fg-soft placeholder-faint resize-none mb-2 touch-manipulation"
          />
          <button
            onClick={postComment}
            disabled={posting || !newComment.trim()}
            className={`w-full py-2.5 disabled:bg-raised disabled:text-faint text-sm font-medium rounded-lg transition-colors touch-manipulation ${BUTTON_TONE.primary}`}
          >
            {posting ? <><Spinner context="comment" /></> : "Post comment"}
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-danger mb-3">
          {error}
        </p>
      )}

      {/* Comment list — grouped with replies */}
      <div className="space-y-3 flex-1 overflow-y-auto mb-4">
        {(() => {
          // Group: top-level comments with their replies
          const topLevel = displayComments.filter(c => !c.parent_id);
          const repliesMap = new Map<string, Comment[]>();
          for (const c of displayComments) {
            if (c.parent_id) {
              if (!repliesMap.has(c.parent_id)) repliesMap.set(c.parent_id, []);
              repliesMap.get(c.parent_id)!.push(c);
            }
          }

          if (topLevel.length === 0 && displayComments.length === 0) {
            return (
              <p className="text-xs text-muted text-center py-4">
                {comments.length > 0 ? "All comments resolved" : selectedText ? "No comments yet." : "Select text to comment on it."}
              </p>
            );
          }

          return topLevel.map((comment) => {
            const isActive = activeCommentId === comment.id;
            const isResolved = !!comment.resolved;
            const replies = repliesMap.get(comment.id) || [];

            return (
              <div key={comment.id}>
                {/* Parent comment */}
                <div
                  ref={(el) => { commentRefs.current[comment.id] = el; }}
                  onClick={() => {
                    if (comment.anchor_text) {
                      onActiveCommentChange(comment.id);
                      // Always scroll, even if already active
                      const el = document.querySelector(
                        `[data-comment-id="${comment.id}"]`
                      );
                      if (el) {
                        el.scrollIntoView({ behavior: "smooth", block: "center" });
                      }
                      // On mobile the panel covers the editor — close it so the
                      // user sees the highlighted anchor text in the document.
                      if (window.innerWidth < 1024 && onClosePanel) {
                        onClosePanel();
                      }
                    }
                  }}
                  className={`rounded-2xl border p-4 transition-colors ${
                    comment.anchor_text ? "cursor-pointer" : ""
                  } ${isResolved ? "opacity-60" : ""} ${
                    isActive
                      ? "border-accent-line bg-accent-tint-strong/30 ring-1 ring-accent-line"
                      : "border-line bg-surface hover:bg-raised/80"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-semibold text-fg-strong">
                      {comment.author_name}
                    </span>
                    <span className="text-xs text-muted">
                      {timeAgo(comment.created_at, now)}
                    </span>
                    {isResolved && (
                      <Badge tone="success">Resolved</Badge>
                    )}
                  </div>
                  {comment.anchor_text && (
                    <p className={`text-[13px] italic mb-2 border-l-2 pl-2 ${
                      isActive ? "text-accent-hover border-accent" : "text-accent border-accent-line"
                    }`}>
                      &ldquo;{comment.anchor_text.slice(0, 80)}
                      {comment.anchor_text.length > 80 ? "..." : ""}&rdquo;
                    </p>
                  )}
                  <p className="text-[15px] text-fg-strong leading-normal">
                    {comment.content}
                  </p>
                  <div className="flex gap-3 mt-2">
                    {canResolve && (
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleResolve(comment.id, isResolved); }}
                        className="tap inline-flex items-center text-[13px] font-semibold text-muted hover:text-fg-soft transition-colors"
                      >
                        {isResolved ? "Reopen" : "Resolve"}
                      </button>
                    )}
                    {canComment && !isResolved && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setReplyingTo(replyingTo === comment.id ? null : comment.id); setReplyText(""); }}
                        className="tap inline-flex items-center text-[13px] font-semibold text-accent hover:text-accent-hover transition-colors"
                      >
                        Reply
                      </button>
                    )}
                  </div>
                </div>

                {/* Replies */}
                {replies.length > 0 && (
                  <div className="ml-4 mt-1 space-y-1 border-l-2 border-line pl-3">
                    {replies.map((reply) => (
                      <div
                        key={reply.id}
                        ref={(el) => { commentRefs.current[reply.id] = el; }}
                        className="rounded-lg p-2 bg-surface/50"
                      >
                        <div className="flex items-center gap-2 mb-0.5">
                          <span className="text-[11px] font-semibold text-muted">
                            {reply.author_name}
                          </span>
                          <span className="text-[11px] text-muted">
                            {timeAgo(reply.created_at, now)}
                          </span>
                        </div>
                        <p className="text-xs text-muted leading-relaxed">
                          {reply.content}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Reply form */}
                {replyingTo === comment.id && (
                  <div className="ml-4 mt-1 border-l-2 border-accent-line/30 pl-3">
                    <textarea
                      autoFocus
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          if (replyText.trim() && !posting) postReply(comment.id);
                        }
                      }}
                      placeholder={`Reply to ${comment.author_name}…${postKey}`}
                      rows={2}
                      className="w-full bg-surface border border-line rounded-lg px-3 py-2 text-xs text-fg-soft placeholder-faint resize-none mb-1 touch-manipulation"
                    />
                    <div className="flex gap-2">
                      <button
                        onClick={() => postReply(comment.id)}
                        disabled={posting || !replyText.trim()}
                        className={`px-3 py-1.5 disabled:bg-raised disabled:text-faint text-xs rounded-lg transition-colors touch-manipulation ${BUTTON_TONE.primary}`}
                      >
                        {posting ? "..." : "Reply"}
                      </button>
                      <button
                        onClick={() => { setReplyingTo(null); setReplyText(""); }}
                        className="px-3 py-1.5 text-xs text-muted hover:text-fg-soft transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          });
        })()}
      </div>
    </div>
  );
}
