import StateView from './StateView.jsx';
import MatchCharts from './MatchCharts.jsx';

const th = 'px-2 py-1 text-left font-bold';
const td = 'px-2 py-1 font-score tabular-nums';

/** One innings card from the server's Innings object (spec section 22). */
function InningsCard({ inn }) {
  const ex = inn.extras;
  return (
    <section aria-labelledby={`sc-inn-${inn.innings}`} data-testid={`innings-${inn.innings}`} className="space-y-3">
      <h2 id={`sc-inn-${inn.innings}`} className="font-display text-xl font-bold">
        {inn.battingTeam}: {inn.runs}/{inn.wickets} <span className="text-base font-normal text-ink-muted">({inn.overs} ov, RR {Number(inn.runRate).toFixed(2)})</span>
      </h2>
      {inn.target != null ? <p className="text-sm">Target {inn.target}</p> : null}
      <h3 className="font-display text-lg font-bold">Batting</h3>
      <div className="overflow-x-auto">
        <table className="w-full">
          <caption className="sr-only">Batting, innings {inn.innings}</caption>
          <thead>
            <tr><th scope="col" className={th}>Batter</th><th scope="col" className={th}>R</th><th scope="col" className={th}>B</th><th scope="col" className={th}>4s</th><th scope="col" className={th}>6s</th><th scope="col" className={th}>SR</th></tr>
          </thead>
          <tbody>
            {inn.batting.map((b) => (
              <tr key={b.playerId} className="border-t border-border">
                <td className="px-2 py-1">
                  {b.name}
                  {b.onStrike ? <span aria-label="on strike">*</span> : null}
                  <span className="block text-sm text-ink-muted">{b.dismissal}</span>
                </td>
                <td className={td}>{b.runs}</td><td className={td}>{b.balls}</td><td className={td}>{b.fours}</td><td className={td}>{b.sixes}</td><td className={td}>{b.strikeRate.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="font-display text-lg font-bold">Extras</h3>
      <p data-testid="extras">
        {ex.total} (wd {ex.wides}, nb {ex.noBalls}, b {ex.byes}, lb {ex.legByes})
      </p>
      <h3 className="font-display text-lg font-bold">Bowling</h3>
      {inn.bowling.length === 0 ? (
        <p className="text-ink-muted">No overs bowled yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <caption className="sr-only">Bowling, innings {inn.innings}</caption>
            <thead>
              <tr><th scope="col" className={th}>Bowler</th><th scope="col" className={th}>O</th><th scope="col" className={th}>M</th><th scope="col" className={th}>R</th><th scope="col" className={th}>W</th><th scope="col" className={th}>Econ</th></tr>
            </thead>
            <tbody>
              {inn.bowling.map((b) => (
                <tr key={b.playerId} className="border-t border-border">
                  <td className="px-2 py-1">{b.name}{b.current ? <span className="sr-only"> (bowling)</span> : null}</td>
                  <td className={td}>{b.overs}</td><td className={td}>{b.maidens}</td><td className={td}>{b.runs}</td><td className={td}>{b.wickets}</td><td className={td}>{b.economy.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div>
        <h3 className="font-display text-lg font-bold">Fall of wickets</h3>
        {inn.fallOfWickets.length === 0 ? (
          <p className="text-ink-muted">No wickets yet.</p>
        ) : (
          <ol data-testid="fow" className="flex flex-wrap gap-x-3 text-sm">
            {inn.fallOfWickets.map((f) => (
              <li key={f.wicket}>
                {f.runs}-{f.wicket} ({f.player}, {f.over} ov)
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

/**
 * Scorecard tab: one card per innings of the current cycle (newest first), then the run chart.
 * `innings` comes from GET /api/matches/:id; `balls` are the current cycle's balls.
 */
export default function ScorecardTab({ innings = [], balls = [], result = null, onRetry, failed = false }) {
  if (failed && innings.length === 0) {
    return <StateView kind="error" heading="Couldn't load the scorecard." onRetry={onRetry} />;
  }
  if (innings.length === 0) {
    return <StateView kind="empty" heading="No scorecard yet">The scorecard appears once play starts.</StateView>;
  }
  const ordered = [...innings].sort((a, b) => b.innings - a.innings);
  return (
    <div className="space-y-6">
      {result ? <p className="font-bold text-accent">{result}</p> : null}
      {ordered.map((inn) => (
        <InningsCard key={inn.innings} inn={inn} />
      ))}
      <MatchCharts innings={innings} balls={balls} />
    </div>
  );
}
