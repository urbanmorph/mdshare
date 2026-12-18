import { Suspense, lazy, useEffect, useId, useRef, useState } from "react";
import { writeClipboard } from "../../lib/copy-text";
import { downloadMarkdown } from "../../lib/download-markdown";
import { menuIndex } from "../../lib/focus-keys";
import { useModeChoice, type ModeChoice } from "../../lib/color-mode";
import { shareLabelFor, shareLinkFor } from "../../lib/share-link";
import type { Permission } from "../../lib/tokens";
import type { ExpiryNotice } from "../../lib/expiry-notice";

interface DocumentMenuProps {
  /** The markdown as this tab shows it. */
  content: string;
  title: string;
  permission: Permission;
  /** When the document, or this link, stops working: shown under Download markdown. */
  expiry?: ExpiryNotice | null;
  /** Admins share by making links in the Share links panel, never by sharing their own key. */
  onOpenLinks: () => void;
}

// Loaded only when a reader opens it, so the reader's download stays small.
const ReportDialog = lazy(() => import("./report-dialog"));

const MODES: { value: ModeChoice; label: string }[] = [
  { value: "system", label: "Match system" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Opens the system share sheet with this link, or copies it where there is none. True when copied. */
async function shareLink(url: string, title: string): Promise<boolean> {
  if (navigator.share) {
    try {
      await navigator.share({ title: `${title} | mdshare`, text: title, url });
      return false;
    } catch {
      // The share sheet was dismissed: copy the link instead.
    }
  }
  return writeClipboard(url);
}

const ITEM_BASE = "flex w-full min-h-11 sm:min-h-9 rounded-md px-3 text-left text-sm text-fg-soft hover:bg-raised focus:bg-raised focus:outline-none";
const ITEM = `${ITEM_BASE} items-center`;
/** An item with a second, smaller line under its label. */
const ITEM_TWO_LINES = `${ITEM_BASE} flex-col items-start justify-center py-1.5`;

/** The "⋯" menu of the document header (menu button pattern): download, share, theme, About, Report. */
export function DocumentMenu({ content, title, permission, expiry, onOpenLinks }: DocumentMenuProps) {
  const [choice, setChoice] = useModeChoice();
  const [open, setOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [notice, setNotice] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  // Focus the first item when the menu opens; close it on a click outside.
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(id);
  }, [notice]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const list = items();
    const next = menuIndex(list.length, list.indexOf(document.activeElement as HTMLElement), e.key);
    if (next === null) return;
    e.preventDefault();
    list[next].focus();
  };

  // Runs an item's action, then closes the menu and returns focus to its button.
  const choose = (action: () => void) => {
    action();
    close(true);
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="More"
        title="More"
        className="tap inline-flex items-center justify-center p-2.5 rounded-lg text-muted hover:text-fg-soft hover:bg-raised transition-colors touch-manipulation"
      >
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="5" cy="12" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="19" cy="12" r="2" />
        </svg>
      </button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="More"
          onKeyDown={onMenuKey}
          className="absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border border-line bg-surface p-1 shadow-lg"
        >
          <button type="button" role="menuitem" tabIndex={-1} className={expiry ? ITEM_TWO_LINES : ITEM} onClick={() => choose(() => downloadMarkdown(content, title))}>
            <span>Download markdown</span>
            {expiry && <span className={`text-xs ${expiry.soon ? "text-accent" : "text-muted"}`}>{expiry.text}</span>}
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={ITEM}
            onClick={() =>
              choose(() => {
                const url = shareLinkFor(window.location.href, permission);
                if (url === null) onOpenLinks();
                else shareLink(url, title).then((copied) => copied && setNotice("Link copied"));
              })
            }
          >
            {shareLabelFor(permission)}
          </button>
          <div role="group" aria-label="Theme" className="my-1 border-y border-line py-1">
            <p aria-hidden="true" className="px-3 pt-1 pb-0.5 text-xs text-muted">Theme</p>
            {MODES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={choice === value}
                tabIndex={-1}
                className={`${ITEM} justify-between`}
                onClick={() => choose(() => setChoice(value))}
              >
                {label}
                {choice === value && <span aria-hidden="true" className="text-accent">✓</span>}
              </button>
            ))}
          </div>
          <a role="menuitem" tabIndex={-1} href="/about" className={ITEM}>
            About mdshare
          </a>
          {permission !== "admin" && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-haspopup="dialog"
              className={`${ITEM} text-muted`}
              onClick={() => {
                setOpen(false);
                setReporting(true);
              }}
            >
              Report this document…
            </button>
          )}
        </div>
      )}
      {reporting && (
        <Suspense fallback={null}>
          <ReportDialog
            onClose={() => {
              setReporting(false);
              button.current?.focus();
            }}
          />
        </Suspense>
      )}
      {/* "Link copied" after Share falls back to the clipboard: shown, and read out. */}
      <span
        aria-live="polite"
        className={notice ? "absolute right-0 top-full z-50 mt-1 whitespace-nowrap rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-fg-soft" : "sr-only"}
      >
        {notice}
      </span>
    </div>
  );
}
