/**
 * Sticky score block shown above the tab content. `score` is the `score` object of the newest ball
 * ({ runs, wickets, overs, runRate, target }); pass null before any ball has arrived.
 */
export default function ScoreBlock({ title, score, innings }) {
  return (
    <section
      aria-label="Score"
      data-testid="score-block"
      className="sticky top-0 z-10 border-b border-border bg-surface px-4 py-3"
    >
      {title ? <p className="text-sm text-ink-muted">{title}</p> : null}
      {score ? (
        <div className="flex flex-wrap items-baseline gap-x-4">
          <p className="font-score text-4xl">
            {score.runs}/{score.wickets}
          </p>
          <p className="font-score text-xl">
            <span className="sr-only">Overs </span>
            {score.overs}
            <span className="ml-1 text-sm text-ink-muted">ov</span>
          </p>
          <p className="text-sm text-ink-muted">
            RR <span className="font-score">{score.runRate}</span>
            {innings ? <span className="ml-3">Innings {innings}</span> : null}
            {score.target != null ? <span className="ml-3">Target {score.target}</span> : null}
          </p>
        </div>
      ) : (
        <p className="font-score text-2xl text-ink-muted">Yet to start</p>
      )}
    </section>
  );
}
