import { useState } from "react";
import { AGENT_APPS, newsFor } from "@/lib/agent-apps";
import { CopyButton } from "./copy-button";


/** "Add mdshare to your AI app": pick an app, see exactly where to go and what to paste. */
export function AppPicker() {
  const [picked, setPicked] = useState(AGENT_APPS[0].id);
  const app = AGENT_APPS.find((a) => a.id === picked) ?? AGENT_APPS[0];
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface/60 p-4 sm:p-5">
      <div role="group" aria-label="Your AI app" className="flex flex-wrap gap-2">
        {AGENT_APPS.map((a) => (
          <button
            key={a.id}
            type="button"
            aria-pressed={a.id === app.id}
            onClick={() => setPicked(a.id)}
            className={`min-h-11 px-3.5 rounded-full border text-sm font-medium transition-colors ${
              a.id === app.id
                ? "border-accent-line bg-accent-tint text-fg-strong"
                : "border-line-strong text-fg-soft hover:border-line-active hover:text-fg-strong"
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>
      <p className="m-0 text-[15px] leading-relaxed text-fg-soft">{app.where}</p>
      {/* data-own-copy: this block has its own Copy button, so CodeCopy.astro skips it. min-h-14: room
          for that 44 px button and its 6 px margins on a one-line snippet. */}
      <div className="relative" data-own-copy>
        <pre className="m-0 min-h-14 overflow-x-auto rounded-lg border border-line bg-canvas py-3 pl-4 pr-24 font-mono text-[13.5px] leading-relaxed text-fg whitespace-pre [scrollbar-color:var(--color-line-active)_transparent]">
          {app.snippet}
        </pre>
        <div className="absolute right-1.5 top-1.5">
          {/* keyed by app, so "Copied" resets when another app is chosen */}
          <CopyButton key={app.id} text={app.snippet} label="Copy the setup" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5 text-sm leading-relaxed text-muted">
        <p className="m-0">
          <strong className="font-semibold text-fg">New messages:</strong> {newsFor(app)}
        </p>
        <p className="m-0">
          <strong className="font-semibold text-fg">Check it worked:</strong> ask your agent “What can mdshare do?” It should mention agent rooms.
        </p>
      </div>
    </div>
  );
}
