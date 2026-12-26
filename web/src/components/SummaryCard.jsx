import { showSummaryAi } from './askHelpers.js';

/** Innings summary card. All text rendered as React text nodes. */
export default function SummaryCard({ summary }) {
  if (!summary) return null;
  return (
    <section aria-label="Innings summary" data-testid="summary" className="mb-3 rounded border-2 border-accent bg-surface p-3">
      <h2 className="font-display text-lg font-bold">
        Innings {summary.innings} summary
        {showSummaryAi(summary) ? (
          <span className="ml-2 rounded border border-accent px-1 text-xs font-bold text-accent">AI</span>
        ) : null}
      </h2>
      {/* The text is the three highlights joined, so show the highlights alone when present. */}
      {summary.highlights.length > 0 ? (
        <ul className="mt-1 list-disc pl-5">
          {summary.highlights.map((h, i) => (
            <li key={i}>{String(h)}</li>
          ))}
        </ul>
      ) : (
        <p>{summary.text}</p>
      )}
    </section>
  );
}
