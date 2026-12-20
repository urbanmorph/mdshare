
import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { ShortcutsHelp } from "@/components/ui/shortcuts-help";
import { rovingIndex, toolbarButtons } from "../../lib/focus-keys";
import { toolbarState, promptForLink, promptForImage } from "./toolbar-state";
import { TOOLBAR_FRAME, TOOLBAR_ROW } from "./toolbar-frame";

interface ToolbarProps {
  editor: Editor;
  isAdmin?: boolean;
}

/** `active` is set only on buttons that turn a format on and off; it becomes aria-pressed. */
function ToolbarButton({
  onClick,
  active,
  children,
  title,
}: {
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
  title: string;
}) {
  return (
    <button
      type="button"
      // mousedown would move focus out of the editor and lose the selection; the action runs on
      // click, which Enter and Space also fire
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={`${TOOLBAR_ROW} min-w-[44px] sm:min-w-[32px] shrink-0 flex items-center justify-center gap-1.5 px-1.5 rounded text-sm font-semibold transition-colors touch-manipulation ${
        active
          ? "bg-raised-hover text-fg-strong"
          : "text-muted hover:bg-raised hover:text-fg-strong active:bg-raised-hover"
      }`}
    >
      {children}
    </button>
  );
}

/** A named set of buttons (role="group"); a line separates it from the next one. */
function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center gap-0.5 border-r border-line pr-1 mr-1 sm:pr-1.5 sm:mr-1.5">
      {children}
    </div>
  );
}

/** The visible name beside an icon, for buttons an icon alone doesn't explain. */
function Label({ children }: { children: React.ReactNode }) {
  return <span className="text-xs font-medium">{children}</span>;
}


/** Only the button at `at` is in the Tab order. */
function setTabStop(list: HTMLButtonElement[], at: number) {
  list.forEach((b, i) => (b.tabIndex = i === at ? 0 : -1));
}

/**
 * One Tab stop for the whole toolbar: arrow keys, Home and End move between its buttons, and Tab
 * goes on to the text (WAI-ARIA toolbar pattern). Works on whatever buttons it contains.
 */
function useRovingToolbar() {
  const ref = useRef<HTMLDivElement>(null);
  // Buttons come and go (table tools), so mark the one Tab stop after every render: the focused
  // button if focus is in the toolbar, else the one already marked, else the first.
  useLayoutEffect(() => {
    const list = toolbarButtons(ref.current);
    const marked = list.findIndex((b) => b.tabIndex === 0 && b === document.activeElement);
    const kept = list.findIndex((b) => b.dataset.tabStop === "1");
    const at = marked >= 0 ? marked : kept >= 0 ? kept : 0;
    setTabStop(list, at);
  });
  const handlers = {
    onFocus: (e: FocusEvent<HTMLDivElement>) => {
      const list = toolbarButtons(e.currentTarget);
      const at = list.indexOf(e.target as Element as HTMLButtonElement);
      if (at < 0) return;
      list.forEach((b, i) => (b.dataset.tabStop = i === at ? "1" : ""));
      setTabStop(list, at);
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      const list = toolbarButtons(e.currentTarget);
      // keys pressed in the shortcuts dialog (inside the toolbar) are the dialog's
      const at = list.indexOf(e.target as HTMLButtonElement);
      if (at < 0) return;
      const next = rovingIndex(list.length, at, e.key);
      if (next === null) return;
      e.preventDefault();
      list[next].focus();
    },
  };
  return [ref, handlers] as const;
}

export function Toolbar({ editor, isAdmin }: ToolbarProps) {
  // Re-renders when the selection moves into or out of a mark or block.
  const active = useEditorState({ editor, selector: ({ editor }) => toolbarState(editor) });
  const [toolbarRef, toolbarKeys] = useRovingToolbar();
  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      ref={toolbarRef}
      {...toolbarKeys}
      className={`flex flex-nowrap items-center overflow-x-auto scrollbar-thin ${TOOLBAR_FRAME}`}>
      <Group label="Text">
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBold().run()}
          active={active.bold}
          title="Bold"
        >
          <b>B</b>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleItalic().run()}
          active={active.italic}
          title="Italic"
        >
          <i>I</i>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleStrike().run()}
          active={active.strike}
          title="Strikethrough"
        >
          <s>S</s>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleCode().run()}
          active={active.code}
          title="Inline code"
        >
          <span className="font-mono text-xs">&lt;/&gt;</span>
        </ToolbarButton>
      </Group>
      <Group label="Headings">
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          active={active.h1}
          title="Heading 1"
        >
          <span className="text-xs">H1</span>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          active={active.h2}
          title="Heading 2"
        >
          <span className="text-xs">H2</span>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          active={active.h3}
          title="Heading 3"
        >
          <span className="text-xs">H3</span>
        </ToolbarButton>
      </Group>
      <Group label="Blocks">
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          active={active.bulletList}
          title="Bullet list"
        >
          &#8226;
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          active={active.orderedList}
          title="Ordered list"
        >
          <span className="text-xs">1.</span>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          active={active.blockquote}
          title="Blockquote"
        >
          &ldquo;
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          active={active.codeBlock}
          title="Code block"
        >
          <span className="font-mono text-xs">{"{}"}</span>
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
          title="Horizontal rule"
        >
          <span className="text-xs">―</span>
        </ToolbarButton>
      </Group>
      <Group label="Insert">
        <ToolbarButton
          onClick={() => promptForLink(editor)}
          active={active.link}
          title="Link"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m9.86-2.313a4.5 4.5 0 00-1.242-7.244l-4.5-4.5a4.5 4.5 0 00-6.364 6.364L4.343 8.04" />
          </svg>
          <Label>Link</Label>
        </ToolbarButton>
        <ToolbarButton onClick={() => promptForImage(editor)} title="Insert image (by URL)">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A1.5 1.5 0 0021.75 19.5v-15A1.5 1.5 0 0020.25 3H3.75A1.5 1.5 0 002.25 4.5v15A1.5 1.5 0 003.75 21zM15.75 8.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" />
          </svg>
          <Label>Image</Label>
        </ToolbarButton>
        <ToolbarButton
          onClick={() =>
            editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
          title="Insert table"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 01-1.125-1.125M3.375 19.5h7.5c.621 0 1.125-.504 1.125-1.125m-9.75 0V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125m18.375 2.625V5.625m0 12.75c0 .621-.504 1.125-1.125 1.125m1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-7.5A1.125 1.125 0 0112 18.375m9.75-12.75c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125m19.5 0v1.5c0 .621-.504 1.125-1.125 1.125M2.25 5.625v1.5c0 .621.504 1.125 1.125 1.125m0 0h17.25m-17.25 0h7.5c.621 0 1.125.504 1.125 1.125M3.375 8.25c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125m17.25-3.75h-7.5c-.621 0-1.125.504-1.125 1.125m8.625-1.125c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125m-17.25 0h7.5m-7.5 0c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125M12 10.875v-1.5m0 1.5c0 .621-.504 1.125-1.125 1.125M12 10.875c0 .621.504 1.125 1.125 1.125m-2.25 0c.621 0 1.125.504 1.125 1.125M10.875 12h-1.5m1.5 0c.621 0 1.125.504 1.125 1.125M12 12h1.5m-1.5 0c0 .621-.504 1.125-1.125 1.125M20.625 10.875c-.621 0-1.125.504-1.125 1.125v1.5" />
          </svg>
          <Label>Table</Label>
        </ToolbarButton>
      </Group>
      {active.table && (
        <Group label="Table">
          <ToolbarButton
            onClick={() => editor.chain().focus().addColumnAfter().run()}
            title="Add column"
          >
            <span className="text-xs">Add column</span>
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().addRowAfter().run()}
            title="Add row"
          >
            <span className="text-xs">Add row</span>
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().deleteColumn().run()}
            title="Delete column"
          >
            <span className="text-xs text-danger">Delete column</span>
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().deleteRow().run()}
            title="Delete row"
          >
            <span className="text-xs text-danger">Delete row</span>
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().deleteTable().run()}
            title="Delete table"
          >
            <span className="text-xs text-danger">Delete table</span>
          </ToolbarButton>
        </Group>
      )}
      <Group label="History">
        <ToolbarButton
          onClick={() => editor.chain().focus().undo().run()}
          title="Undo"
        >
          &#8617;
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().redo().run()}
          title="Redo"
        >
          &#8618;
        </ToolbarButton>
      </Group>
      <ShortcutsHelp isAdmin={isAdmin} />
    </div>
  );
}
