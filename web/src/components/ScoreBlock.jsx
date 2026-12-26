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
    <section aria-label="Score" data-testid="score-block" className="sticky top-0 z-10 bg-header px-4 py-3 text-header-ink">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-semibold">{battingTeam ?? 'Yet to start'}</p>
        {newest ? <p className="text-sm opacity-80">Innings {newest.innings}</p> : null}
      </div>
      {score ? (
        <>
          <div className="flex flex-wrap items-baseline gap-x-4">
            <p className="font-score text-5xl tabular-nums">
              {score.runs}/{score.wickets}
            </p>
            <p className="font-score text-2xl tabular-nums">
              <span className="sr-only">Overs </span>
              {score.overs}
              <span className="ml-1 text-sm opacity-80">ov</span>
            </p>
            <p className="ml-auto text-sm opacity-80">
              RR <span className="font-score text-lg tabular-nums">{Number(score.runRate).toFixed(2)}</span>
            </p>
          </div>
          {chase ? (
            <p data-testid="chase" className="text-sm font-semibold">
              Target {score.target}. Need {chase.need} from {chase.ballsLeft} balls.
            </p>
          ) : null}
          {batters.length > 0 ? (
            <p data-testid="batters" className="mt-2 flex flex-wrap gap-x-4 border-t border-current pt-2 text-sm tabular-nums">
              {batters.map((b) => (
                <span key={b.name}>
                  {b.name}
                  {b.onStrike ? <span aria-label="on strike">*</span> : null} {b.runs} ({b.balls})
                </span>
              ))}
            </p>
          ) : null}
          {bowler ? (
            <p data-testid="bowler" className="text-sm tabular-nums opacity-80">
              {bowler.name} {bowler.overs}-{bowler.maidens}-{bowler.runs}-{bowler.wickets}
            </p>
          ) : null}
        </>
      ) : (
        <p className="font-score text-2xl opacity-80">Yet to start</p>
      )}
      {result ? (
        <p data-testid="result" className="mt-2 font-bold">
          {result}
        </p>
      ) : null}
    </section>
  );
}