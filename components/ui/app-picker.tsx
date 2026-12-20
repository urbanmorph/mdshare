import { useState } from "react";
import { AGENT_APPS, newsFor } from "@/lib/agent-apps";
import { CopyButton } from "./copy-button";

/** "Add mdshare to your AI app": pick an app, then its steps: where to go and what to paste, and how
 *  to check it worked. Also says how new room messages reach you in that app. */
export function AppPicker() {
  const [picked, setPicked] = useState(AGENT_APPS[0].id);
  const app = AGENT_APPS.find((a) => a.id === picked) ?? AGENT_APPS[0];
  return (
    <div className="flex flex-col gap-6">
      <div role="group" aria-label="Your AI app" className="flex flex-wrap gap-2.5">
        {AGENT_APPS.map((a) => (
          <button
            key={a.id}
            type="button"
            aria-pressed={a.id === app.id}
            onClick={() => setPicked(a.id)}
            className={`min-h-11 flex-[1_1_130px] rounded-[14px] border px-4 py-2.5 text-[17px] font-semibold text-fg-strong transition-colors ${
              a.id === app.id ? "border-accent-line bg-accent-tint" : "border-line bg-surface hover:border-line-active"
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>
      <ol className="m-0 flex list-none flex-col p-0">
        <li className="flex gap-5 border-t border-line py-6">
          <span aria-hidden="true" className="min-w-7 font-mono text-[28px] font-semibold leading-none text-accent">1</span>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <p className="m-0 text-lg leading-normal text-fg-strong">{app.where}</p>
            {/* data-own-copy: this block has its own Copy button, so CodeCopy.astro skips it. The button is the
                snippet's sibling in the flow, so no text can run under it: beside a short snippet, below a long
                one on a phone. The snippet wraps (Copy copies the exact text), so all of it shows. */}
            <div className="flex flex-wrap items-start justify-end gap-2 rounded-xl bg-raised p-1.5" data-own-copy>
              <pre className="m-0 min-w-0 flex-[1_1_16rem] py-1.5 pl-2.5 font-mono text-[15px] leading-relaxed text-fg-strong whitespace-pre-wrap [overflow-wrap:anywhere]">
                {app.snippet}
              </pre>
              {/* keyed by app, so "Copied" resets when another app is chosen */}
              <CopyButton key={app.id} text={app.snippet} label="Copy the setup" />
            </div>
          </div>
        </li>
        <li className="flex gap-5 border-y border-line py-6">
          <span aria-hidden="true" className="min-w-7 font-mono text-[28px] font-semibold leading-none text-accent">2</span>
          <p className="m-0 min-w-0 flex-1 text-lg leading-normal text-fg">
            <strong className="font-semibold text-fg-strong">Check it worked:</strong> ask your assistant “What can mdshare do?” It should mention agent rooms.
          </p>
        </li>
      </ol>
      <p className="m-0 text-base leading-relaxed text-fg">
        <strong className="font-semibold text-fg-strong">New messages:</strong> {newsFor(app)}
      </p>
    </div>
  );
}
