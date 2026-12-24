import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import StateView from '../components/StateView.jsx';

// POST /api/matches/:id/simulate actions. A pause resumes by itself after 5 minutes.
const ACTIONS = [
  ['pause', 'Pause'],
  ['start', 'Resume'],
  ['step', 'Bowl one ball'],
  ['wicket', 'Bowl a wicket'],
  ['reset', 'Restart the match'],
];

export default function Admin() {
  const { isAdmin } = useAuth();
  const [matches, setMatches] = useState([]);
  const [matchId, setMatchId] = useState('demo');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!isAdmin) return undefined;
    const ctl = new AbortController();
    api('/matches', { signal: ctl.signal })
      .then((d) => {
        const list = d.matches ?? [];
        setMatches(list);
        if (list.length > 0) setMatchId(String(list[0].id ?? list[0]._id));
      })
      .catch(() => {});
    return () => ctl.abort();
  }, [isAdmin]);

  // Blocked state: no admin content is rendered for non-admins.
  if (!isAdmin) {
    return <StateView kind="blocked" />;
  }

  async function run(action) {
    setBusy(true);
    setResult(null);
    try {
      const d = await api(`/matches/${encodeURIComponent(matchId)}/simulate`, {
        method: 'POST',
        body: { action },
      });
      setResult({ ok: true, text: `${action} done. Simulator is ${d.status}${d.seq ? `, last ball seq ${d.seq}` : ''}.` });
    } catch (e) {
      setResult({ ok: false, text: `${action} failed: ${e.message}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="ad-h">
      <h1 id="ad-h" className="mb-3 font-display text-2xl font-bold">
        Admin
      </h1>
      <div className="mb-3">
        <label htmlFor="admin-match" className="block font-medium">
          Match
        </label>
        <select
          id="admin-match"
          value={matchId}
          onChange={(e) => setMatchId(e.target.value)}
          className="mt-1 rounded border border-border bg-surface p-2 text-ink"
        >
          {matches.length === 0 ? <option value={matchId}>{matchId}</option> : null}
          {matches.map((m) => {
            const id = String(m.id ?? m._id);
            return (
              <option key={id} value={id}>
                {m.teamA && m.teamB ? `${m.teamA} vs ${m.teamB}` : id}
              </option>
            );
          })}
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        {ACTIONS.map(([action, label]) => (
          <button
            key={action}
            type="button"
            disabled={busy}
            onClick={() => run(action)}
            className="rounded bg-accent px-3 py-2 font-medium text-bg disabled:opacity-60"
          >
            {label}
          </button>
        ))}
      </div>
      <p role="status" aria-live="polite" className={`mt-3 ${result && !result.ok ? 'text-wicket' : ''}`}>
        {result?.text ?? ''}
      </p>
    </section>
  );
}
