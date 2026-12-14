import { useState } from "react";
import { AGENT_APPS } from "@/lib/agent-apps";
import { CopyButton } from "./copy-button";

const ASK = "ask your agent “anything new in the room?” when you want. This app can't watch a room by itself.";
const WATCHES = "nothing to set up. Your agent watches the room and tells you in one short line when something arrives.";

/** "Add mdshare to your AI app": pick an app, see exactly where to go and what to paste. */
export function AppPicker() {
  const [picked, setPicked] = useState(AGENT_APPS[0].id);
  const app = AGENT_APPS.find((a) => a.id === picked) ?? AGENT_APPS[0];
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-neutral-800 bg-neutral-900/60 p-4 sm:p-5">
      <div role="group" aria-label="Your AI app" className="flex flex-wrap gap-2">
        {AGENT_APPS.map((a) => (
          <button
            key={a.id}
            type="button"
            aria-pressed={a.id === app.id}
            onClick={() => setPicked(a.id)}
            className={`min-h-11 px-3.5 rounded-full border text-sm font-medium transition-colors ${
              a.id === app.id
                ? "bg-indigo-600 border-indigo-600 text-white"
                : "border-neutral-700 text-neutral-300 hover:border-neutral-500 hover:text-white"
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>
      <p className="m-0 text-[15px] leading-relaxed text-neutral-300">{app.where}</p>
      <div className="relative">
        <pre className="m-0 overflow-x-auto rounded-lg border border-neutral-800 bg-neutral-950 py-3 pl-4 pr-24 font-mono text-[13.5px] leading-relaxed text-neutral-200 whitespace-pre [scrollbar-color:#404040_transparent]">
          {app.snippet}
        </pre>
        <div className="absolute right-1.5 top-1.5">
          {/* keyed by app, so "Copied" resets when another app is chosen */}
          <CopyButton key={app.id} text={app.snippet} label="Copy the setup" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5 text-sm leading-relaxed text-neutral-400">
        <p className="m-0">
          <strong className="font-semibold text-neutral-200">New messages:</strong> {app.watches ? WATCHES : ASK}
        </p>
        <p className="m-0">
          <strong className="font-semibold text-neutral-200">Check it worked:</strong> ask your agent “What can mdshare do?” It should mention agent rooms.
        </p>
      </div>
    </div>
  );
}
