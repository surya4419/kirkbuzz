import { useState } from 'react';
import StateView from './StateView.jsx';
import { runProgression } from '../lib/runProgression.js';

const W = 320;
const H = 180;
const PAD = { l: 36, r: 12, t: 12, b: 32 };

function ProgressionChart({ balls, current }) {
  const list = Array.isArray(balls) ? balls : [];
  const cycle = list[list.length - 1]?.cycle ?? null;
  const inningsList = [...new Set(list.filter((b) => cycle == null || (b.cycle ?? null) === cycle).map((b) => b.innings))].sort();
  const [picked, setPicked] = useState(null);
  const innings = inningsList.includes(picked) ? picked : current ?? inningsList[0] ?? 1;
  const series = runProgression(list, { cycle, innings });
  const maxOver = Math.max(1, ...series.map((p) => p.over));
  const maxRuns = Math.max(1, ...series.map((p) => p.runs));
  const x = (o) => PAD.l + ((o - 1) / Math.max(1, maxOver - 1)) * (W - PAD.l - PAD.r);
  const y = (r) => H - PAD.b - (r / maxRuns) * (H - PAD.t - PAD.b);
  const pts = series.map((p) => `${series.length === 1 ? (PAD.l + W - PAD.r) / 2 : x(p.over)},${y(p.runs)}`).join(' ');
  const last = series[series.length - 1];
  const summary = last
    ? `Run progression, innings ${innings}: ${last.runs} runs after ${last.over} completed overs.`
    : `Run progression, innings ${innings}: no completed overs yet.`;

  return (
    <section aria-labelledby="sc-prog" data-testid="run-progression">
      <h2 id="sc-prog" className="font-display text-lg font-bold">Run progression</h2>
      {inningsList.length > 1 && (
        <div className="my-1 flex gap-2" role="group" aria-label="Innings">
          {inningsList.map((i) => (
            <button
              key={i}
              type="button"
              aria-pressed={i === innings}
              onClick={() => setPicked(i)}
              className={`min-h-[44px] rounded border border-border px-3 font-bold ${i === innings ? 'bg-accent text-bg' : 'bg-surface text-ink'}`}
            >
              Innings {i}
            </button>
          ))}
        </div>
      )}
      {series.length === 0 ? (
        <p className="text-ink-muted">No completed overs yet.</p>
      ) : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="h-auto w-full max-w-md text-ink">
            <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} stroke="var(--border)" />
            <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={H - PAD.b} stroke="var(--border)" />
            <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="2" />
            {series.map((p) => (
              <circle key={p.over} cx={series.length === 1 ? (PAD.l + W - PAD.r) / 2 : x(p.over)} cy={y(p.runs)} r="2.5" fill="var(--accent)" />
            ))}
            <text x={PAD.l - 4} y={y(0) + 4} textAnchor="end" fontSize="10" fill="currentColor">0</text>
            <text x={PAD.l - 4} y={PAD.t + 4} textAnchor="end" fontSize="10" fill="currentColor">{maxRuns}</text>
            <text x={PAD.l} y={H - PAD.b + 14} textAnchor="middle" fontSize="10" fill="currentColor">1</text>
            <text x={W - PAD.r} y={H - PAD.b + 14} textAnchor="end" fontSize="10" fill="currentColor">{maxOver}</text>
            <text x={(PAD.l + W - PAD.r) / 2} y={H - 4} textAnchor="middle" fontSize="11" fill="currentColor">Over</text>
            <text x={10} y={H / 2} textAnchor="middle" fontSize="11" fill="currentColor" transform={`rotate(-90 10 ${H / 2})`}>Runs</text>
          </svg>
          <table className="sr-only">
            <caption>Cumulative runs by completed over, innings {innings}</caption>
            <thead><tr><th scope="col">Over</th><th scope="col">Cumulative runs</th></tr></thead>
            <tbody>
              {series.map((p) => (
                <tr key={p.over}><td>{p.over}</td><td>{p.runs}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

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
      <ProgressionChart balls={balls} current={ordered[0].innings} />
    </div>
  );
}
