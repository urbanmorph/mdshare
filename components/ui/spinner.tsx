type SpinnerContext = "upload" | "comment" | "link" | "panel-comments" | "panel-links";

// One plain line for each wait: status text, not entertainment.
const TEXT: Record<SpinnerContext, string> = {
  upload: "Uploading…",
  comment: "Posting comment…",
  link: "Making link…",
  "panel-comments": "Loading comments…",
  "panel-links": "Loading share links…",
};

export function Spinner({ context }: { context: SpinnerContext }) {
  return (
    <span className="inline-flex items-center gap-2">
      <svg
        className="w-4 h-4 animate-spin text-indigo-400"
        fill="none"
        viewBox="0 0 24 24"
      >
        <circle
          className="opacity-25"
          cx="12"
          cy="12"
          r="10"
          stroke="currentColor"
          strokeWidth="4"
        />
        <path
          className="opacity-75"
          fill="currentColor"
          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
        />
      </svg>
      <span role="status" className="text-sm text-neutral-400">{TEXT[context]}</span>
    </span>
  );
}
