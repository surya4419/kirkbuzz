/** Labelled input with an inline error linked through aria-describedby. */
export default function Field({ id, label, error, ...props }) {
  const errId = `${id}-error`;
  return (
    <div className="mb-3">
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      <input
        id={id}
        name={id}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errId : undefined}
        className="mt-1 w-full rounded border border-border bg-surface p-2 text-ink"
        {...props}
      />
      {error ? (
        <p id={errId} className="mt-1 text-wicket">
          {error}
        </p>
      ) : null}
    </div>
  );
}
