/** Distinct, textual state panels (loading, empty, error, blocked...). */
export default function StateMessage({ kind, title, children }) {
  const urgent = kind === 'error' || kind === 'blocked';
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      data-state={kind}
      className="rounded border border-border bg-surface p-4"
    >
      <p className="font-bold">{title}</p>
      {children ? <div className="mt-1 text-ink-muted">{children}</div> : null}
    </div>
  );
}
