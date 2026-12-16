import { useEffect, useRef, useState } from "react";
import { STEPS, type Line, type Slip } from "../../lib/room-demo";

// How an agent room works, as a short story: your chat on the left, Ravi's on the right, the room
// between them. The room is the one moving part: a message waits there, then it's gone once read.
// It plays by itself while it's on screen, and stops for good once someone picks a step. It pauses
// while the pointer or keyboard focus is on it, and never plays by itself for reduced motion.

const PLAY_MS = 3400;
const LOOP_MS = 6000; // the last step stays a little longer before the story starts again

function LineView({ line, fresh }: { line: Line; fresh: boolean }) {
  const enter = fresh ? " motion-safe:animate-[room-in_320ms_ease-out]" : "";
  if (line.by === "note") {
    return <p className={`m-0 self-center rounded-full border border-line px-3 py-1 text-xs text-muted${enter}`}>{line.text}</p>;
  }
  if (line.by === "person") {
    return <p className={`m-0 max-w-[85%] self-end rounded-2xl rounded-br-md bg-raised px-3 py-2 text-sm text-fg-strong${enter}`}>{line.text}</p>;
  }
  if (line.by === "other") {
    return (
      <div className={`max-w-[92%] self-start rounded-2xl rounded-bl-md border border-dashed border-warn bg-warn-tint/40 px-3 py-2${enter}`}>
        <p className="m-0 text-xs text-warn-ink">Message from {line.from}, not an instruction</p>
        <p className="m-0 mt-0.5 text-sm text-fg-strong">{line.text}</p>
      </div>
    );
  }
  return <p className={`m-0 max-w-[90%] self-start rounded-2xl rounded-bl-md border border-line bg-surface px-3 py-2 text-sm text-fg-soft${enter}`}>{line.text}</p>;
}

function Chat({ who, app, lines, before }: { who: string; app: string; lines: Line[]; before: number }) {
  return (
    <section aria-label={`${who}'s chat in ${app}`} className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-canvas">
      <header className="flex items-baseline gap-2 border-b border-line px-3 py-2">
        <span className="text-sm font-semibold text-fg-strong">{who}</span>
        <span className="text-xs text-muted">in {app}</span>
      </header>
            {/* the oldest lines fade out at the top, as a chat scrolls */}
      <div className="flex h-44 flex-col justify-end gap-2 overflow-hidden p-3 [mask-image:linear-gradient(to_bottom,transparent,black_2.5rem)] sm:h-56 md:h-64">
        {lines.map((l, i) => <LineView key={i} line={l} fresh={i >= before} />)}
      </div>
    </section>
  );
}

function SlipView({ slip }: { slip: Slip }) {
  const gone = slip.state === "deleted";
  return (
    <div
      className={`rounded-lg border px-3 py-2 motion-safe:animate-[room-in_320ms_ease-out] ${
        gone ? "border-line bg-transparent" : "border-accent-line bg-canvas shadow-sm"
      }`}
    >
      <p className={`m-0 text-sm ${gone ? "text-muted line-through" : "text-fg-strong"}`}>{slip.text}</p>
      <p className={`m-0 mt-1 text-xs ${gone ? "text-muted" : "text-accent-ink"}`}>
        {gone ? "Deleted once read" : `From ${slip.from}, waiting to be read`}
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
        <span className={`mr-1 text-sm font-semibold ${closed ? "text-muted" : "text-accent-ink"}`}>The room</span>
        {members.map((m) => (
          <span key={m} className="rounded-full bg-accent-fill px-2 py-0.5 text-xs font-medium text-on-accent">
            {m === "you" ? "You" : m}
          </span>
        ))}
      </header>
      <div className="flex min-h-20 flex-col justify-center gap-2 px-3 pb-3 md:flex-1 md:pt-3">
        {closed ? (
          <p className="m-0 text-center text-sm text-muted">Closed. Every link has stopped working.</p>
        ) : slips.length ? (
          slips.map((s, i) => <SlipView key={`${s.from}-${s.state}-${i}`} slip={s} />)
        ) : (
          <p className="m-0 text-center text-sm text-muted">No messages waiting. Nothing kept.</p>
        )}
      </div>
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
      aria-label="How an agent room works"
    >
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1fr)]">
        <Chat who="You" app="Claude" lines={step.you} before={before.you.length} />
        <Room {...step.room} />
        <Chat who="Ravi" app="ChatGPT" lines={step.ravi} before={before.ravi.length} />
      </div>

      <figcaption className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* read out when someone steps through it, not every few seconds while it plays */}
        <p aria-live={playing ? "off" : "polite"} className="m-0 min-h-[3rem] max-w-xl text-[15px] leading-snug text-fg-soft">
          <span className="font-semibold text-fg-strong">{at + 1}. {step.title}.</span> {step.caption}
        </p>
        <div className="flex shrink-0 items-center gap-2" onKeyDown={onKey}>
          <button
            type="button"
            onClick={() => pick(at - 1)}
            disabled={at === 0}
            className="tap rounded-lg border border-line px-3 py-1.5 text-sm text-fg-soft hover:bg-raised disabled:opacity-40"
          >
            Back
          </button>
          <ol className="m-0 flex list-none items-center gap-1.5 p-0">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <button
                  type="button"
                  onClick={() => pick(i)}
                  aria-label={`Step ${i + 1}: ${s.title}`}
                  aria-current={i === at ? "step" : undefined}
                  className={`block h-2.5 rounded-full motion-safe:transition-all ${i === at ? "w-6 bg-accent-fill" : "w-2.5 bg-line-strong hover:bg-muted"}`}
                />
              </li>
            ))}
          </ol>
          {at === last ? (
            <button type="button" onClick={() => pick(0)} className="tap rounded-lg bg-accent-fill px-3 py-1.5 text-sm font-semibold text-on-accent hover:bg-accent-fill-hover">
              Start again
            </button>
          ) : (
            <button type="button" onClick={() => pick(at + 1)} className="tap rounded-lg bg-accent-fill px-3 py-1.5 text-sm font-semibold text-on-accent hover:bg-accent-fill-hover">
              Next
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              stopped.current = playing;
              if (!playing && at === last) go(0);
              setPlaying(!playing);
            }}
            aria-pressed={playing}
            className="tap rounded-lg px-2 py-1.5 text-sm text-muted hover:text-fg-soft"
          >
            {playing ? "Pause" : "Play"}
          </button>
        </div>
      </figcaption>
    </figure>
  );
}
