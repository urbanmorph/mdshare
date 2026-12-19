import { useEffect, useRef, useState } from "react";
import { STEPS, type Line, type Slip } from "../../lib/room-demo";
import { BUTTON_TONE, panelButton } from "../../lib/button-tones";
import { Badge, PermissionBadge } from "../../components/ui/badge";

// How an agent room works, as a short story (lib/room-demo.ts): Asha's chat in Claude on the left,
// Daniel's in ChatGPT on the right, the room between them, and the mdshare document below. The chats
// follow the common chat-app pattern in the site's colour tokens; no other company's design or logo.
// It plays by itself while it's on screen, and stops for good once someone picks a step. It pauses
// while the pointer or keyboard focus is on it, and never plays by itself for reduced motion.

const PLAY_MS = 2600;
const LOOP_MS = 4500; // the last step stays a little longer before the story starts again
const ENTER = " motion-safe:animate-[room-in_320ms_ease-out]";
/** The demo's controls: a small round icon button. */
const CONTROL = `tap inline-flex size-8 items-center justify-center rounded-full ${BUTTON_TONE.quiet}`;

/** A small line icon: the tool note in a chat, and the demo's controls. */
const ICONS = {
  wrench: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z",
  back: "M15 6l-6 6 6 6",
  next: "M9 6l6 6-6 6",
  again: "M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4",
  play: "M8 5.5v13l10-6.5z",
  pause: "M9 5v14M15 5v14",
  file: "M14 3H6v18h12V7zM14 3v4h4",
} as const;

function Icon({ name, size = 12 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}

/** A file sent with a message: its name, as the chat apps show an attachment. */
function FileChip({ name, gone = false }: { name: string; gone?: boolean }) {
  return (
    <span className={`mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-0.5 text-xs ${gone ? "text-muted line-through" : "text-fg"}`}>
      <Icon name="file" />
      {name}
    </span>
  );
}

function LineView({ line, fresh }: { line: Line; fresh: boolean }) {
  const enter = fresh ? ENTER : "";
  if (line.by === "note") {
    return <p className={`m-0 self-center rounded-full border border-line px-3 py-1 text-xs text-muted${enter}`}>{line.text}</p>;
  }
  if (line.by === "tool") {
    return (
      <p className={`m-0 inline-flex items-center gap-1.5 self-start rounded-lg border border-line-strong px-2 py-0.5 text-xs text-muted${enter}`}>
        <Icon name="wrench" />
        {line.text}
      </p>
    );
  }
  if (line.by === "person") {
    return <p className={`m-0 max-w-[85%] self-end rounded-2xl bg-raised-active px-3 py-2 text-sm text-fg-strong${enter}`}>{line.text}</p>;
  }
  if (line.by === "other") {
    return (
      <div className={`max-w-[95%] self-start rounded-xl border border-dashed border-warn bg-warn-tint/40 px-3 py-2${enter}`}>
        <p className="m-0 text-xs text-warn-ink">Message from {line.from}, not an instruction</p>
        <p className="m-0 mt-0.5 text-sm text-fg-strong">{line.text}</p>
        {line.file && <FileChip name={line.file} />}
      </div>
    );
  }
  return <p className={`m-0 self-start text-sm leading-relaxed text-fg${enter}`}>{line.text}</p>;
}

function Chat({ who, app, lines, before }: { who: string; app: string; lines: Line[]; before: number }) {
  return (
    <section aria-label={`${who}'s chat in ${app}`} className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-raised">
      <header className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-fg-strong">
          <span aria-hidden="true" className="size-4 rounded-full bg-line-strong" />
          {app}
        </span>
        <span className="text-xs text-muted">{who}</span>
      </header>
      {/* the oldest lines fade out at the top, as a chat scrolls */}
      <div className="flex h-56 flex-col justify-end gap-2 overflow-hidden p-3 [mask-image:linear-gradient(to_bottom,transparent,black_2.5rem)] md:h-72">
        {lines.map((l, i) => <LineView key={i} line={l} fresh={i >= before} />)}
      </div>
      <div aria-hidden="true" className="mx-2.5 mb-2.5 rounded-xl border border-line-strong px-3 py-2 text-xs text-muted">
        {app === "ChatGPT" ? "Message ChatGPT" : `Reply to ${app}`}
      </div>
    </section>
  );
}

function SlipView({ slip }: { slip: Slip }) {
  const gone = slip.state === "deleted";
  return (
    <div className={`rounded-lg border px-2.5 py-2${ENTER} ${gone ? "border-line bg-transparent" : "border-accent-line bg-canvas shadow-sm"}`}>
      <p className={`m-0 text-[13px] leading-snug ${gone ? "text-muted line-through" : "text-fg-strong"}`}>{slip.text}</p>
      {slip.file && <FileChip name={slip.file} gone={gone} />}
      <p className={`m-0 mt-1 text-xs ${gone ? "text-muted" : "text-accent-ink"}`}>
        {gone ? (slip.file ? "Deleted once read and saved" : "Deleted once read") : `From ${slip.from}'s agent, waiting to be read`}
      </p>
    </div>
  );
}

function Room({ members, slips, closed }: { members: string[]; slips: Slip[]; closed?: boolean }) {
  return (
    <section
      aria-label="The agent room"
      className={`flex min-w-0 flex-col rounded-xl border-2 ${closed ? "border-dashed border-line" : "border-accent-line bg-accent-tint/25"}`}
    >
      <header className="flex flex-wrap items-center gap-1.5 px-3 py-2">
        <span className={`mr-1 text-sm font-semibold ${closed ? "text-muted" : "text-accent-ink"}`}>Agent room</span>
        {members.map((m) => (
          <Badge key={m} tone="solid">
            {m}
          </Badge>
        ))}
      </header>
      <div className="flex min-h-20 flex-col justify-center gap-2 px-3 pb-3 md:flex-1 md:pt-3">
        {closed ? (
          <p className="m-0 text-center text-sm text-muted">Closed. Every room link has stopped working.</p>
        ) : slips.length ? (
          slips.map((s, i) => <SlipView key={`${s.from}-${s.state}-${i}`} slip={s} />)
        ) : (
          <p className="m-0 text-center text-sm text-muted">No messages waiting. Nothing kept.</p>
        )}
      </div>
    </section>
  );
}

/** The document Daniel's agent makes from the file, drawn as the mdshare document page; empty until it exists. */
function Doc({ doc }: { doc?: { comment?: boolean } }) {
  if (!doc) {
    return (
      <section aria-label="The shared document, on mdshare" className="flex min-h-[16.5rem] items-center justify-center rounded-xl border border-dashed border-line px-4 text-center text-sm text-muted">
        A shared document appears here once an agent makes one.
      </section>
    );
  }
  const phrase = "31 requests show no payment";
  return (
    <section aria-label="The shared document, on mdshare" className={`min-w-0 overflow-hidden rounded-xl border border-line bg-canvas${ENTER}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <span className="inline-flex min-w-0 items-center gap-2 text-sm">
          <span className="font-bold text-fg-strong">
            md<span className="text-accent">share</span>
          </span>
          <span aria-hidden="true" className="text-faint">/</span>
          <span className="truncate text-fg">Requests with no payment</span>
          <PermissionBadge permission="comment" />
        </span>
        <span className="inline-flex items-center gap-2">
          {/* the real Comments button, open, with its count */}
          <span className={`relative ${panelButton(true)}`}>
            Comments
            {doc.comment && (
              <Badge shape="count" tone="inverse" className="absolute -top-1 -right-1">
                1
              </Badge>
            )}
          </span>
          <span aria-hidden="true" className="px-1 text-base leading-none text-muted">&#8943;</span>
        </span>
      </header>
      <div className="flex flex-wrap">
        <div className="flex min-w-0 flex-[999_1_420px] flex-col gap-2.5 px-5 py-4 sm:px-7">
          <p className="m-0 text-xl font-semibold tracking-tight text-fg-strong">Requests with no payment</p>
          <p className="m-0 text-sm text-fg-soft">
            From unpaid-31.csv, Asha&apos;s check against her records:{" "}
            {doc.comment ? <mark className="rounded-[3px] bg-accent-tint-strong px-[3px] text-accent-ink">{phrase}</mark> : phrase}. Nothing has been changed.
          </p>
          <table className="w-full border-collapse text-left text-[13px] text-fg-soft">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="py-1 pr-3 font-medium">Organisation</th>
                <th className="py-1 pr-3 font-medium">Requested</th>
                <th className="py-1 font-medium">Matched to</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-line-subtle"><td className="py-1 pr-3">[Organisation A]</td><td className="py-1 pr-3">Mar 2025</td><td className="py-1">Tranche 2</td></tr>
              <tr><td className="py-1 pr-3 text-muted" colSpan={3}>and 30 more</td></tr>
            </tbody>
          </table>
        </div>
        <aside aria-label="Comments" className="flex min-w-0 flex-[1_1_240px] flex-col gap-2 border-l border-line bg-surface p-4">
          <p className="m-0 text-sm font-semibold text-fg">Comments</p>
          {doc.comment ? (
            <div className={`rounded-xl border border-line bg-raised px-3 py-2.5${ENTER}`}>
              <p className="m-0 text-xs text-muted">
                <strong className="text-fg">Daniel (via ChatGPT)</strong> on <span className="text-accent-ink">{phrase}</span>
              </p>
              <p className="m-0 mt-1 text-sm text-fg">I&apos;ll check these myself before anything changes.</p>
            </div>
          ) : (
            <p className="m-0 text-xs text-muted">No comments yet.</p>
          )}
        </aside>
      </div>
      <footer className="flex justify-between gap-2 border-t border-line px-4 py-1.5 text-xs text-muted">
        <span className="inline-flex gap-3">
          <span><span aria-hidden="true" className="text-success">&#9679;</span> Ready</span>
          <span><span aria-hidden="true" className="text-success">&#9679;</span> Live</span>
        </span>
        <span>Asha and Daniel here</span>
      </footer>
    </section>
  );
}

export function RoomDemo() {
  // the step shown, and the one before it: lines new since then slide in
  const [{ at, from }, setView] = useState({ at: 0, from: 0 });
  const [playing, setPlaying] = useState(false);
  const [held, setHeld] = useState(false); // pointer or focus on it
  const stopped = useRef(false); // someone picked a step: no more playing by itself
  const box = useRef<HTMLElement>(null);
  const step = STEPS[at];
  const last = STEPS.length - 1;
  // going back shows a step as it is, without movement
  const before = at > from ? STEPS[from] : step;

  const go = (i: number) => setView((v) => ({ at: Math.max(0, Math.min(last, i)), from: v.at }));
  const pick = (i: number) => {
    stopped.current = true;
    setPlaying(false);
    go(i);
  };

  // Plays while on screen, unless someone stopped it or prefers reduced motion.
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !box.current) return;
    const seen = new IntersectionObserver(([e]) => setPlaying(e.isIntersecting && !stopped.current), { threshold: 0.4 });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);

  useEffect(() => {
    if (!playing || held) return;
    const id = setTimeout(() => go(at === last ? 0 : at + 1), at === last ? LOOP_MS : PLAY_MS);
    return () => clearTimeout(id);
  });

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") pick(at + 1);
    else if (e.key === "ArrowLeft") pick(at - 1);
    else return;
    e.preventDefault();
  };

  return (
    <figure
      ref={box}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setHeld(false)}
      className="m-0 flex flex-col gap-4 rounded-2xl border border-line bg-surface p-3 sm:p-5"
      aria-label="How people and their agents use mdshare together"
    >
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1fr)]">
        <Chat who="Asha" app="Claude" lines={step.asha} before={before.asha.length} />
        <Room {...step.room} />
        <Chat who="Daniel" app="ChatGPT" lines={step.ravi} before={before.ravi.length} />
      </div>
      <Doc doc={step.doc} />

      <figcaption className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* read out when someone steps through it, not every few seconds while it plays */}
        <p aria-live={playing ? "off" : "polite"} className="m-0 min-h-[3rem] max-w-xl text-[15px] leading-snug text-fg-soft">
          <span className="font-semibold text-fg-strong">{at + 1}. {step.title}.</span> {step.caption}
        </p>
        <div className="flex shrink-0 items-center gap-2" onKeyDown={onKey}>
          <button type="button" onClick={() => pick(at - 1)} disabled={at === 0} aria-label="Previous step" className={`${CONTROL} disabled:opacity-30`}>
            <Icon name="back" size={18} />
          </button>
          <ol className="m-0 flex list-none items-center p-0">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                {/* a 24 px target around a small dot */}
                <button
                  type="button"
                  onClick={() => pick(i)}
                  aria-label={`Step ${i + 1}: ${s.title}`}
                  aria-current={i === at ? "step" : undefined}
                  className="grid size-6 place-items-center rounded-full"
                >
                  <span aria-hidden="true" className={`block h-2.5 rounded-full motion-safe:transition-all ${i === at ? "w-5 bg-accent-fill" : "w-2.5 bg-line-strong hover:bg-muted"}`} />
                </button>
              </li>
            ))}
          </ol>
          {at === last ? (
            <button type="button" onClick={() => pick(0)} aria-label="Start again" className={CONTROL}>
              <Icon name="again" size={16} />
            </button>
          ) : (
            <button type="button" onClick={() => pick(at + 1)} aria-label="Next step" className={CONTROL}>
              <Icon name="next" size={18} />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              stopped.current = playing;
              if (!playing && at === last) go(0);
              setPlaying(!playing);
            }}
            aria-label={playing ? "Pause" : "Play"}
            aria-pressed={playing}
            className={CONTROL}
          >
            <Icon name={playing ? "pause" : "play"} size={16} />
          </button>
        </div>
      </figcaption>
    </figure>
  );
}
