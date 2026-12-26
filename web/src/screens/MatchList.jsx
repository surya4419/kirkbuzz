import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import StateView from '../components/StateView.jsx';
import Tabs from '../components/Tabs.jsx';
import staticList from '../data/staticMatchList.json';
import { formatMatchDate } from './staticMatchHelpers.js';

// Live comes from the server. Finished and Upcoming are fixed data (scripts/generate-static-matches.mjs).
const LIST_TABS = ['live', 'finished', 'upcoming'];
const LIST_LABELS = { live: 'Live', finished: 'Finished', upcoming: 'Upcoming' };

const card = 'rounded border border-border bg-surface p-3';

function LiveMatches() {
  const [status, setStatus] = useState('loading');
  const [matches, setMatches] = useState([]);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setStatus('loading');
    api('/matches', { signal: ctl.signal })
      .then((d) => {
        setMatches(d.matches ?? []);
        setStatus('ready');
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        setError(e);
        setStatus('error');
      });
    return () => ctl.abort();
  }, [attempt]);

  if (status === 'loading') return <StateView kind="loading" heading="Loading matches…" />;
  if (status === 'error') {
    return (
      <StateView kind="error" heading="Could not load matches" onRetry={() => setAttempt((n) => n + 1)}>
        <p>{error?.message}</p>
      </StateView>
    );
  }
  if (matches.length === 0) return <StateView kind="empty" heading="No matches yet" />;
  return (
    <ul className="space-y-2">
      {matches.map((m) => {
        const id = m.id ?? m._id;
        return (
          <li key={id} className={card}>
            <Link to={`/matches/${encodeURIComponent(id)}`} className="font-bold underline">
              {m.teamA && m.teamB ? `${m.teamA} vs ${m.teamB}` : id}
            </Link>
            {m.status ? <span className="ml-2 text-ink-muted">({m.status})</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

function StaticMatches({ matches, base }) {
  return (
    <ul className="space-y-2">
      {matches.map((m) => (
        <li key={m.id} className={card}>
          <Link to={`/${base}/${m.id}`} className="font-bold underline">
            {m.teamA} vs {m.teamB}
          </Link>
          <p className="text-sm text-ink-muted">
            {formatMatchDate(m.date)}
            {m.startTime ? `, ${m.startTime}` : ''} · {m.venue}
          </p>
          {m.result ? <p className="text-sm font-bold">{m.result}</p> : null}
        </li>
      ))}
    </ul>
  );
}

export default function MatchList() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const active = LIST_TABS.includes(requested) ? requested : 'live';
  // Keep the tab in the URL so Back from a match returns to the same list.
  const onChange = (id) => setParams(id === 'live' ? {} : { tab: id }, { replace: true });

  return (
    <section aria-labelledby="ml-h">
      <h1 id="ml-h" className="mb-3 font-display text-2xl font-bold">
        Matches
      </h1>
      <Tabs
        idPrefix="ml"
        label="Match lists"
        ids={LIST_TABS}
        labels={LIST_LABELS}
        active={active}
        onChange={onChange}
        panels={{
          live: <LiveMatches />,
          finished: <StaticMatches matches={staticList.finished} base="results" />,
          upcoming: <StaticMatches matches={staticList.upcoming} base="upcoming" />,
        }}
      />
    </section>
  );
}
