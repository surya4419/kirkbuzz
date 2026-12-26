import { Link, useParams } from 'react-router-dom';
import data from '../data/staticMatches.json';
import Tabs from '../components/Tabs.jsx';
import ScorecardTab from '../components/ScorecardTab.jsx';
import NotFound from './NotFound.jsx';
import { formatMatchDate } from './staticMatchHelpers.js';

const TABS = ['summary', 'scorecard'];
const LABELS = { summary: 'Summary', scorecard: 'Scorecard' };

function Summary({ match }) {
  const [first, second] = match.innings;
  return (
    <div className="space-y-3">
      <ul className="card divide-y divide-border" aria-label="Innings totals">
        {[first, second].map((inn) => (
          <li key={inn.innings} className="flex items-baseline justify-between gap-2 py-2 font-score text-xl tabular-nums">
            <span className="font-bold">{inn.battingTeam}</span>
            <span>
              {inn.runs}/{inn.wickets} <span className="text-base text-ink-muted">({inn.overs} ov)</span>
            </span>
          </li>
        ))}
      </ul>
      <section aria-labelledby="fm-pom" className="card">
        <h2 id="fm-pom" className="card-title font-display font-bold">Player of the match</h2>
        <p>
          <span className="font-bold">{match.playerOfMatch.name}</span> ({match.playerOfMatch.team})
          {match.playerOfMatch.figures ? `: ${match.playerOfMatch.figures}` : ''}
        </p>
      </section>
      <section aria-labelledby="fm-hl" className="card">
        <h2 id="fm-hl" className="card-title font-display font-bold">Highlights</h2>
        <ul className="list-disc space-y-1 pl-5">
          {match.highlights.map((h, i) => (
            <li key={i}>{h}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default function FinishedMatch() {
  const { id } = useParams();
  const match = data.finished.find((m) => m.id === id);
  if (!match) return <NotFound />;
  return (
    <section aria-labelledby="fm-h" className="space-y-3">
      <Link to="/?tab=finished" className="inline-flex items-center text-sm text-accent underline">
        Back to finished matches
      </Link>
      <div className="rounded-xl bg-header px-4 py-3 text-header-ink">
        <h1 id="fm-h" className="font-display text-2xl font-bold">
          {match.teamA} vs {match.teamB}
        </h1>
        <p className="text-sm opacity-80">
          {formatMatchDate(match.date)} · {match.venue}
        </p>
        <p className="text-sm opacity-80">{match.toss}</p>
        <p className="mt-2 font-bold" data-testid="result">{match.result}</p>
      </div>
      <Tabs
        idPrefix="fm"
        label="Finished match sections"
        ids={TABS}
        labels={LABELS}
        panels={{
          summary: <Summary match={match} />,
          scorecard: <ScorecardTab innings={match.innings} balls={match.balls} />,
        }}
      />
    </section>
  );
}