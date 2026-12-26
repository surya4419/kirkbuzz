import SummaryCard from './SummaryCard.jsx';
import StateView from './StateView.jsx';

/**
 * Summary tab: the innings summaries, newest first. Each has 3 highlights made from the
 * stored balls; the "AI" badge marks the ones Gemini phrased (every figure is checked
 * against the data before they are accepted).
 */
export default function SummaryTab({ summaries = [], currentCycle = null }) {
  if (summaries.length === 0) {
    return (
      <StateView kind="empty" heading="No innings summary yet">
        A summary with three highlights appears here as soon as an innings ends.
      </StateView>
    );
  }
  return (
    <div className="space-y-3">
      <h2 className="font-display text-xl font-bold">Innings summaries</h2>
      {summaries.map((s) => (
        <div key={`${s.cycle}:${s.innings}`}>
          {currentCycle != null && s.cycle !== currentCycle ? (
            <p className="mb-1 text-sm text-ink-muted">Previous match</p>
          ) : null}
          <SummaryCard summary={s} />
        </div>
      ))}
    </div>
  );
}
