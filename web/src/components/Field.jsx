/** Labelled input with an inline error linked through aria-describedby. */
export default function Field({ id, label, error, ...props }) {
  const errId = `${id}-error`;
  return (
    <div className="mb-4">
      <label htmlFor={id} className="block text-sm font-semibold">
        {label}
      </label>
      <input
        id={id}
        name={id}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errId : undefined}
        className={`mt-1 min-h-[44px] w-full rounded-lg border bg-surface px-3 text-ink ${error ? 'border-wicket' : 'border-border'}`}
        {...props}
      />
      {error ? (
        <p id={errId} className="mt-1 text-sm text-wicket">
          {error}
        </p>
      ) : null}
    </div>
  );
}