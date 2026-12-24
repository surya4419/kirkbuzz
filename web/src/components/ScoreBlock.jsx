import { chaseInfo, liveFigures } from '../lib/liveInnings.js';

/**
 * Sticky score block shown above the tab content (spec section 13).
 * `balls` are the current cycle's balls; the newest one carries the score
 * ({ runs, wickets, overs, runRate, target }). `battingTeam` names the side at the crease.
 */
export default function ScoreBlock({ balls = [], battingTeam, result }) {
  const newest = balls[balls.length - 1];
  const score = newest?.score ?? null;
  const { batters, bowler } = liveFigures(balls);
  const chase = chaseInfo(score);
  return (
    <section aria-label="Score" data-testid="score-block" className="sticky top-0 z-10 border-b border-border bg-surface px-4 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-bold">{battingTeam ?? 'Yet to start'}</p>
        {newest ? <p className="text-sm text-ink-muted">Innings {newest.innings}</p> : null}
      </div>
      {score ? (
        <>
          <div className="flex flex-wrap items-baseline gap-x-4">
            <p className="font-score text-4xl tabular-nums">
              {score.runs}/{score.wickets}
            </p>
            <p className="font-score text-xl tabular-nums">
              <span className="sr-only">Overs </span>
              {score.overs}
              <span className="ml-1 text-sm text-ink-muted">ov</span>
            </p>
            <p className="text-sm text-ink-muted">
              RR <span className="font-score tabular-nums">{Number(score.runRate).toFixed(2)}</span>
            </p>
          </div>
          {chase ? (
            <p data-testid="chase" className="text-sm">
              Target {score.target}. Need {chase.need} from {chase.ballsLeft} balls.
            </p>
          ) : null}
          {batters.length > 0 ? (
            <p data-testid="batters" className="mt-1 flex flex-wrap gap-x-4 text-sm tabular-nums">
              {batters.map((b) => (
                <span key={b.name}>
                  {b.name}
                  {b.onStrike ? <span aria-label="on strike">*</span> : null} {b.runs} ({b.balls})
                </span>
              ))}
            </p>
          ) : null}
          {bowler ? (
            <p data-testid="bowler" className="text-sm tabular-nums text-ink-muted">
              {bowler.name} {bowler.overs}-{bowler.maidens}-{bowler.runs}-{bowler.wickets}
            </p>
          ) : null}
        </>
      ) : (
        <p className="font-score text-2xl text-ink-muted">Yet to start</p>
      )}
      {result ? (
        <p data-testid="result" className="mt-1 font-bold text-accent">
          {result}
        </p>
      ) : null}
    </section>
  );
}
