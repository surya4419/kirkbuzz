import { useState } from 'react';
import { perOver, wormSeries } from '../lib/runProgression.js';

// Worm (cumulative runs, both innings) and Manhattan (runs per over, one innings).
// Plain SVG, no chart library. Each chart has an aria-label summary and a
// screen-reader table; innings are told apart by line style, not colour alone.

const W = 340;
const H = 200;
const PAD = { l: 34, r: 10, t: 12, b: 30 };
const MAX_OVERS = 20;
const plotW = W - PAD.l - PAD.r;
const plotH = H - PAD.t - PAD.b;

const niceMax = (n) => Math.max(10, Math.ceil(n / 10) * 10);
const xFor = (over) => PAD.l + (over / MAX_OVERS) * plotW;

function Axes({ maxY, yLabel }) {
  const yTicks = [0, maxY / 2, maxY];
  return (
    <g fontSize="10" fill="currentColor">
      <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} stroke="var(--border)" />
      <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={H - PAD.b} stroke="var(--border)" />
      {yTicks.map((v) => {
        const y = H - PAD.b - (v / maxY) * plotH;
        return (
          <g key={v}>
            <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="var(--border)" strokeDasharray="2 3" />
            <text x={PAD.l - 4} y={y + 3} textAnchor="end">{v}</text>
          </g>
        );
      })}
      {[0, 5, 10, 15, 20].map((o) => (
        <text key={o} x={xFor(o)} y={H - PAD.b + 13} textAnchor="middle">{o}</text>
      ))}
      <text x={PAD.l + plotW / 2} y={H - 3} textAnchor="middle" fontSize="11">Overs</text>
      <text x={9} y={PAD.t + plotH / 2} textAnchor="middle" fontSize="11" transform={`rotate(-90 9 ${PAD.t + plotH / 2})`}>{yLabel}</text>
    </g>
  );
}

function Worm({ balls, cycle, innings }) {
  const series = innings.map((inn) => ({ ...inn, points: wormSeries(balls, { cycle, innings: inn.innings }) }));
  const maxY = niceMax(Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.runs))));
  const y = (r) => H - PAD.b - (r / maxY) * plotH;
  const summary = series
    .map((s) => `${s.battingTeam}: ${s.points[s.points.length - 1].runs} runs after ${s.points[s.points.length - 1].over} overs`)
    .join('; ');
  return (
    <figure className="m-0">
      <figcaption className="font-bold">Worm</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Worm chart. ${summary}.`} className="h-auto w-full max-w-md text-ink">
        <Axes maxY={maxY} yLabel="Runs" />
        {series.map((s, i) => (
          <g key={s.innings}>
            <polyline
              points={s.points.map((p) => `${xFor(p.over)},${y(p.runs)}`).join(' ')}
              fill="none"
              stroke={i === 0 ? 'var(--accent)' : 'var(--six, #5B2FBF)'}
              strokeWidth="2.5"
              strokeDasharray={i === 0 ? undefined : '6 4'}
            />
            {s.points.filter((p) => p.wickets).map((p) => (
              <circle key={p.over} cx={xFor(p.over)} cy={y(p.runs)} r="3.5" fill="var(--wicket, #B81F36)">
                <title>{`${p.wickets} wicket${p.wickets > 1 ? 's' : ''} in over ${p.over}`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
      <ul className="flex flex-wrap gap-x-4 text-sm" aria-hidden="true">
        {series.map((s, i) => (
          <li key={s.innings}>
            <span className="mr-1 inline-block w-6 border-t-2 align-middle" style={{ borderColor: i === 0 ? 'var(--accent)' : 'var(--six, #5B2FBF)', borderTopStyle: i === 0 ? 'solid' : 'dashed' }} />
            {s.battingTeam}
          </li>
        ))}
        <li>
          <span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: 'var(--wicket, #B81F36)' }} /> wicket
        </li>
      </ul>
    </figure>
  );
}

function Manhattan({ balls, cycle, inn }) {
  const overs = perOver(balls, { cycle, innings: inn.innings });
  const maxY = niceMax(Math.max(0, ...overs.map((o) => o.runs)));
  const slot = plotW / MAX_OVERS;
  const total = overs.reduce((s, o) => s + o.runs, 0);
  return (
    <figure className="m-0">
      <figcaption className="font-bold">Manhattan: {inn.battingTeam}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Runs per over for ${inn.battingTeam}: ${overs.length} overs, ${total} runs.`} className="h-auto w-full max-w-md text-ink">
        <Axes maxY={maxY} yLabel="Runs" />
        {overs.map((o) => {
          const h = (o.runs / maxY) * plotH;
          const x = PAD.l + (o.over - 1) * slot + slot * 0.15;
          return (
            <g key={o.over}>
              <rect x={x} y={H - PAD.b - h} width={slot * 0.7} height={h} fill="var(--accent)" opacity={o.complete ? 1 : 0.5} />
              {o.wickets ? (
                <text x={x + slot * 0.35} y={H - PAD.b - h - 3} textAnchor="middle" fontSize="9" fontWeight="700" fill="var(--wicket, #B81F36)">
                  {'W'.repeat(Math.min(o.wickets, 3))}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <caption>Runs and wickets per over, {inn.battingTeam}</caption>
        <thead>
          <tr><th scope="col">Over</th><th scope="col">Runs</th><th scope="col">Wickets</th></tr>
        </thead>
        <tbody>
          {overs.map((o) => (
            <tr key={o.over}><td>{o.over}</td><td>{o.runs}</td><td>{o.wickets}</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** `innings`: the scorecard's Innings objects; `balls`: the current cycle's balls. */
export default function MatchCharts({ innings = [], balls = [] }) {
  const cycle = balls[balls.length - 1]?.cycle ?? null;
  const list = [...innings].sort((a, b) => a.innings - b.innings).filter((i) => balls.some((b) => b.innings === i.innings));
  const [picked, setPicked] = useState(null);
  if (list.length === 0) return null;
  const current = list.find((i) => i.innings === picked) ?? list[list.length - 1];
  return (
    <section aria-labelledby="sc-charts" data-testid="run-progression" className="space-y-3">
      <h2 id="sc-charts" className="font-display text-lg font-bold">Charts</h2>
      <Worm balls={balls} cycle={cycle} innings={list} />
      {list.length > 1 ? (
        <div className="flex gap-2" role="group" aria-label="Manhattan innings">
          {list.map((i) => (
            <button
              key={i.innings}
              type="button"
              aria-pressed={i.innings === current.innings}
              onClick={() => setPicked(i.innings)}
              className={`min-h-[44px] rounded border border-border px-3 font-bold ${i.innings === current.innings ? 'bg-accent text-bg' : 'bg-surface text-ink'}`}
            >
              Innings {i.innings}
            </button>
          ))}
        </div>
      ) : null}
      <Manhattan balls={balls} cycle={cycle} inn={current} />
    </section>
  );
}
