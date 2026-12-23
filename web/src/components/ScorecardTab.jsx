import StateView from './StateView.jsx';
import { batterRows, bowlerRows, dismissalText, fallOfWickets } from '../screens/matchCentreHelpers.js';

import { useState } from 'react';
import { runProgression } from '../lib/runProgression.js';

const W = 320;
const H = 180;
const PAD = { l: 36, r: 12, t: 12, b: 32 };

function ProgressionChart({ balls, state }) {
  const list = Array.isArray(balls) ? balls : [];
  const cycle = state?.cycle ?? list[list.length - 1]?.cycle ?? null;
  const inningsList = [...new Set(list.filter((b) => cycle == null || (b.cycle ?? null) === cycle).map((b) => b.innings))].sort();
  const [picked, setPicked] = useState(null);
  const innings = inningsList.includes(picked) ? picked : state?.innings ?? inningsList[0] ?? 1;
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
const td = 'px-2 py-1 font-score';

/** Scorecard tab: batters, bowlers, extras and fall of wickets for the current innings. */
export default function ScorecardTab({ state, balls, names = {} }) {
  if (!state) return <StateView kind="empty" heading="No scorecard yet">The scorecard appears once play starts.</StateView>;
  const nm = (id) => names[id] ?? id;
  const batters = batterRows(state);
  const bowlers = bowlerRows(state);
  const fow = fallOfWickets(balls, state.innings);
  const ex = state.extras ?? { wide: 0, noball: 0, bye: 0, total: 0 };

  return (
    <div className="space-y-4">
      <p className="font-bold">
        Innings {state.innings}: {state.runs}/{state.wickets}
      </p>
      <section aria-labelledby="sc-bat">
        <h2 id="sc-bat" className="font-display text-lg font-bold">Batting</h2>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr><th className={th}>Batter</th><th className={th}>R</th><th className={th}>B</th><th className={th}>4s</th><th className={th}>6s</th><th className={th}>SR</th></tr>
            </thead>
            <tbody>
              {batters.map((b) => (
                <tr key={b.id} className="border-t border-border">
                  <td className="px-2 py-1">
                    {nm(b.id)}{b.onStrike ? '*' : ''}
                    <span className="block text-sm text-ink-muted">{b.out ? dismissalText(b.dismissal) : 'not out'}</span>
                  </td>
                  <td className={td}>{b.runs}</td><td className={td}>{b.balls}</td><td className={td}>{b.fours}</td><td className={td}>{b.sixes}</td><td className={td}>{b.strikeRate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section aria-labelledby="sc-bowl">
        <h2 id="sc-bowl" className="font-display text-lg font-bold">Bowling</h2>
        {bowlers.length === 0 ? (
          <p className="text-ink-muted">No overs bowled yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr><th className={th}>Bowler</th><th className={th}>O</th><th className={th}>R</th><th className={th}>W</th><th className={th}>Econ</th></tr>
              </thead>
              <tbody>
                {bowlers.map((b) => (
                  <tr key={b.id} className="border-t border-border">
                    <td className="px-2 py-1">{nm(b.id)}</td>
                    <td className={td}>{b.overs}</td><td className={td}>{b.runs}</td><td className={td}>{b.wickets}</td><td className={td}>{b.economy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section aria-labelledby="sc-ex">
        <h2 id="sc-ex" className="font-display text-lg font-bold">Extras</h2>
        <p data-testid="extras">
          {ex.total} (wd {ex.wide}, nb {ex.noball}, b {ex.bye})
        </p>
      </section>
      <section aria-labelledby="sc-fow">
        <h2 id="sc-fow" className="font-display text-lg font-bold">Fall of wickets</h2>
        {fow.length === 0 ? (
          <p className="text-ink-muted">No wickets yet.</p>
        ) : (
          <ol data-testid="fow" className="space-y-1">
            {fow.map((f) => (
              <li key={`${f.wicket}-${f.over}`}>
                {f.runs}-{f.wicket} ({nm(f.batter)}, {f.over} ov)
              </li>
            ))}
          </ol>
        )}
      </section>
      <ProgressionChart balls={balls} state={state} />
    </div>
  );
}
