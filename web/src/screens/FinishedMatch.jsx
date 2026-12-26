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
    <div className="space-y-4">
      <ul className="space-y-1" aria-label="Innings totals">
        {[first, second].map((inn) => (
          <li key={inn.innings} className="font-score text-lg tabular-nums">
            <span className="font-bold">{inn.battingTeam}</span> {inn.runs}/{inn.wickets}{' '}
            <span className="text-ink-muted">({inn.overs} ov)</span>
          </li>
        ))}
      </ul>
      <section aria-labelledby="fm-pom" className="rounded border-2 border-accent bg-surface p-3">
        <h2 id="fm-pom" className="font-display text-lg font-bold">Player of the match</h2>
        <p>
          <span className="font-bold">{match.playerOfMatch.name}</span> ({match.playerOfMatch.team})
          {match.playerOfMatch.figures ? `: ${match.playerOfMatch.figures}` : ''}
        </p>
      </section>
      <section aria-labelledby="fm-hl">
        <h2 id="fm-hl" className="font-display text-lg font-bold">Highlights</h2>
        <ul className="mt-1 list-disc pl-5">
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
      <Link to="/?tab=finished" className="text-sm underline">
        Back to finished matches
      </Link>
      <h1 id="fm-h" className="font-display text-2xl font-bold">
        {match.teamA} vs {match.teamB}
      </h1>
      <p className="text-ink-muted">
        {formatMatchDate(match.date)} · {match.venue}
      </p>
      <p className="text-sm">{match.toss}</p>
      <p className="font-bold text-accent" data-testid="result">{match.result}</p>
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
