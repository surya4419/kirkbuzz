export const STATE_KINDS = [
  'loading',
  'empty',
  'error',
  'reconnecting',
  'caught-up',
  'locked',
  'rate-limited',
  'blocked',
];

// Each state has its own icon, heading and container style so none can be confused with another.
const STATES = {
  loading: { icon: '⏳', heading: 'Loading match…', box: 'rounded-xl border-border bg-surface animate-pulse' },
  empty: { icon: '∅', heading: 'No balls yet', box: 'rounded-xl border-dashed border-border bg-surface' },
  error: { icon: '⚠', heading: 'Something went wrong', box: 'rounded-xl border-2 border-wicket bg-surface', role: 'alert' },
  reconnecting: { icon: '⟳', heading: 'Reconnecting…', box: 'border-y-4 border-extra bg-surface' },
  'caught-up': { icon: '✓', heading: "You're caught up", box: 'rounded-full border-2 border-accent bg-surface' },
  locked: { icon: '🔒', heading: 'Predictions locked for this over', box: 'rounded-xl border-2 border-six bg-surface' },
  'rate-limited': { icon: '⏱', heading: 'Slow down.', box: 'rounded-xl border-2 border-dotted border-extra bg-surface' },
  blocked: { icon: '⛔', heading: 'You need an admin account to view this', box: 'rounded-xl border-4 border-wicket bg-surface', role: 'alert' },
};

/**
 * One of the eight states. Optional props: `heading` overrides the text (e.g. "No messages yet"),
 * `retryAfter` (seconds) for rate-limited, `onRetry` for error, `children` for detail text.
 */
export default function StateView({ kind, heading, retryAfter, onRetry, children }) {
  const s = STATES[kind];
  if (!s) return null;
  let text = heading ?? s.heading;
  if (kind === 'rate-limited' && heading == null) {
    const secs = Math.ceil(Number(retryAfter));
    text = retryAfter != null && Number.isFinite(secs) && secs > 0 ? `Slow down. Try again in ${secs} s` : 'Slow down. Try again shortly';
  }
  return (
    <div
      role={s.role ?? 'status'}
      data-state={kind}
      aria-busy={kind === 'loading' ? 'true' : undefined}
      className={`flex items-start gap-3 border p-4 ${s.box}`}
    >
      <span aria-hidden="true" className="text-2xl">
        {s.icon}
      </span>
      <div className="flex-1">
        <p className="font-bold">{text}</p>
        {children ? <div className="mt-1 text-ink-muted">{children}</div> : null}
        {kind === 'loading' ? (
          <div aria-hidden="true" className="mt-2 space-y-2">
            <div className="h-3 w-3/4 rounded bg-border" />
            <div className="h-3 w-1/2 rounded bg-border" />
          </div>
        ) : null}
        {kind === 'error' && onRetry ? (
          <button type="button" onClick={onRetry} className="mt-2 rounded-lg border border-accent px-4 font-bold text-accent">
            Retry
          </button>
        ) : null}
      </div>
    </div>
  );
}