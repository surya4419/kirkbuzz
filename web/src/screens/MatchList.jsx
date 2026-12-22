import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import StateMessage from '../components/StateMessage.jsx';

export default function MatchList() {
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

  return (
    <section aria-labelledby="ml-h">
      <h1 id="ml-h" className="mb-3 font-display text-2xl font-bold">
        Matches
      </h1>
      {status === 'loading' ? <StateMessage kind="loading" title="Loading matches…" /> : null}
      {status === 'error' ? (
        <StateMessage kind="error" title="Could not load matches">
          <p>{error?.message}</p>
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="mt-2 underline">
            Try again
          </button>
        </StateMessage>
      ) : null}
      {status === 'ready' && matches.length === 0 ? (
        <StateMessage kind="empty" title="No matches yet" />
      ) : null}
      {status === 'ready' && matches.length > 0 ? (
        <ul className="space-y-2">
          {matches.map((m) => {
            const id = m.id ?? m._id;
            return (
              <li key={id} className="rounded border border-border bg-surface p-3">
                <Link to={`/matches/${encodeURIComponent(id)}`} className="font-bold underline">
                  {m.title ?? id}
                </Link>
                {m.status ? <span className="ml-2 text-ink-muted">({m.status})</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
