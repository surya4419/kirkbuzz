import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import StateView from './StateView.jsx';
import {
  BUCKETS,
  canPredict,
  entriesFromMessage,
  leaderboardPath,
  lockedText,
  locksText,
  normaliseWindow,
  overLabel,
  predictionBody,
  sameWindow,
  statusText,
} from './predictHelpers.js';

const SCOPE_LABELS = { all: 'All-time', match: 'This match' };

function Leaderboard({ matchId, message, userId }) {
  const [scope, setScope] = useState('all');
  const [fetched, setFetched] = useState({ all: null, match: null });
  const [status, setStatus] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setStatus('loading');
    api(leaderboardPath(scope, matchId), { signal: ctl.signal })
      .then((d) => {
        setFetched((f) => ({ ...f, [scope]: Array.isArray(d?.leaderboard) ? d.leaderboard : [] }));
        setStatus('ready');
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        setStatus('error');
      });
    return () => ctl.abort();
  }, [scope, matchId, attempt]);
  // A WebSocket message replaces the rows for both scopes.
  useEffect(() => {
    if (!message) return;
    const all = entriesFromMessage(message, 'all');
    const match = entriesFromMessage(message, 'match');
    setFetched((f) => ({ all: all ?? f.all, match: match ?? f.match }));
  }, [message]);
  const rows = fetched[scope];
  // Your rank stays visible even when you are outside the top rows.
  const mine = rows?.find((r) => r.userId === userId);
  const top = rows?.slice(0, 20) ?? [];
  const pinned = mine && !top.includes(mine) ? mine : null;
  const Row = ({ r }) => (
    <li
      aria-current={r.userId === userId ? 'true' : undefined}
      className={`flex items-center gap-3 border-b border-l-4 border-b-border px-3 py-2 ${r.userId === userId ? 'border-l-accent font-bold' : 'border-l-transparent'}`}
    >
      <span className="w-8 text-right tabular-nums text-ink-muted">{r.rank}</span>
      <span className="flex-1 truncate">{r.name}</span>
      <span className="tabular-nums">{r.points} pts</span>
    </li>
  );
  return (
    <section aria-labelledby="lb-h" className="mt-6">
      <h2 id="lb-h" className="card-title font-display font-bold">
        Leaderboard
      </h2>
      <div role="group" aria-label="Leaderboard scope" className="mb-2 flex gap-2">
        {Object.keys(SCOPE_LABELS).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={scope === s}
            onClick={() => setScope(s)}
            className={`rounded-full border px-4 font-bold ${scope === s ? 'border-accent bg-accent text-surface' : 'border-border bg-surface'}`}
          >
            {SCOPE_LABELS[s]}
          </button>
        ))}
      </div>
      {rows == null && status === 'loading' ? (
        <StateView kind="loading" heading="Loading leaderboard…" />
      ) : rows == null && status === 'error' ? (
        <StateView kind="error" heading="Couldn't load the leaderboard." onRetry={() => setAttempt((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <StateView kind="empty" heading="No points yet. Predict an over to get on the board." />
      ) : (
        <>
          {pinned ? (
            <ol data-testid="my-rank" className="mb-2 rounded-xl border border-border bg-surface">
              <Row r={pinned} />
            </ol>
          ) : null}
          <ol data-testid="leaderboard" className="overflow-hidden rounded-xl border border-border bg-surface">
            {top.map((r) => (
              <Row key={r.userId} r={r} />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

function History({ items }) {
  if (!items?.length) return null;
  return (
    <section aria-labelledby="ph-h" className="card mt-4">
      <h3 id="ph-h" className="mb-1 font-bold">
        Your recent predictions
      </h3>
      <ul data-testid="prediction-history" className="divide-y divide-border text-sm">
        {items.map((p) => (
          <li key={p.id} className="flex justify-between gap-2 py-2">
            <span>
              Innings {p.innings}, over {p.over}: {p.bucket}
            </span>
            <span className="tabular-nums">
              {p.void ? 'void' : p.points == null ? 'pending' : `${p.actualRuns} runs, ${p.points} pts`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Predict tab. `windowMsg` is the latest `prediction_window` WS message and `leaderboardMsg`
 * the latest `leaderboard` message; both are held by the parent so they survive tab switches.
 * Fans and admins may predict (admins have fan rights); guests are asked to sign in.
 */
export default function PredictTab({ matchId, windowMsg, leaderboardMsg }) {
  const { user, token } = useAuth();
  const signedIn = Boolean(token && user);
  const [window, setWindow] = useState(null);
  const [prediction, setPrediction] = useState(null);
  const [history, setHistory] = useState([]);
  const [locked, setLocked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(!signedIn);
  const [refresh, setRefresh] = useState(0);
  const windowRef = useRef(null);
  windowRef.current = window;

  const applyWindow = useCallback((w) => {
    const next = normaliseWindow(w);
    if (!sameWindow(next, windowRef.current)) {
      setPrediction(null);
      setError(null);
    }
    setWindow(next);
    setLocked(!next);
  }, []);

  // Window, own prediction and history.
  useEffect(() => {
    if (!signedIn) {
      setLoaded(true);
      return undefined;
    }
    const ctl = new AbortController();
    api(`/matches/${encodeURIComponent(matchId)}/predictions/me`, { signal: ctl.signal })
      .then((d) => {
        applyWindow(d?.window);
        setPrediction(d?.prediction ?? null);
        setHistory(Array.isArray(d?.history) ? d.history : []);
        setLoaded(true);
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        setLoaded(true);
      });
    return () => ctl.abort();
  }, [matchId, signedIn, applyWindow, refresh]);

  // prediction_window: { innings, over, open }. A closed message for our window locks it;
  // the open message for the next over follows straight after.
  useEffect(() => {
    if (!windowMsg || windowMsg.matchId !== matchId) return;
    if (windowMsg.open === false) {
      if (sameWindow(normaliseWindow(windowMsg), windowRef.current)) setLocked(true);
      setRefresh((n) => n + 1); // history may have new scores
      return;
    }
    applyWindow(windowMsg);
  }, [windowMsg, matchId, applyWindow]);

  const submit = async (bucket) => {
    const body = predictionBody(window, bucket);
    if (!body) return;
    setSubmitting(true);
    setError(null);
    try {
      const d = await api(`/matches/${encodeURIComponent(matchId)}/predictions`, { method: 'POST', body });
      setPrediction(d?.prediction ?? { ...body, points: null });
    } catch (e) {
      if (e?.code === 'LOCKED') setLocked(true);
      else if (e?.code === 'DUPLICATE') setError('You already predicted this over.');
      else setError(e?.message ?? "Couldn't save your prediction.");
    } finally {
      setSubmitting(false);
    }
  };

  const open = canPredict({ window, locked, prediction, submitting, signedIn });
  return (
    <div>
      <h2 className="card-title font-display font-bold">
        {window ? `Predict over ${overLabel(window.over)}` : 'Predict the next over'}
      </h2>
      <p data-testid="predict-status" className="mb-2 font-bold">
        {statusText(window, locked)}
      </p>
      {!signedIn ? (
        <p className="mb-2">
          <Link to="/signin" className="inline-flex items-center text-accent underline">
            Sign in
          </Link>{' '}
          to predict how many runs the next over will bring.
        </p>
      ) : !loaded ? (
        <StateView kind="loading" heading="Loading prediction window…" />
      ) : (
        <>
          {locked ? <StateView kind="locked" heading={lockedText(window)} /> : null}
          <div role="group" aria-label="Runs in the over" className="my-2 flex gap-2">
            {BUCKETS.map((b) => (
              <button
                key={b}
                type="button"
                disabled={!open}
                aria-pressed={prediction?.bucket === b}
                onClick={() => submit(b)}
                className={`flex-1 rounded-lg border px-4 py-3 font-score text-2xl disabled:opacity-60 ${
                  prediction?.bucket === b ? 'border-accent bg-accent text-surface' : 'border-border bg-surface'
                }`}
              >
                {b}
              </button>
            ))}
          </div>
          {window && !locked ? <p className="text-sm text-ink-muted">{locksText(window)}</p> : null}
          {prediction ? (
            <p data-testid="my-prediction">
              Your prediction for over {overLabel(prediction.over ?? window?.over)}: <strong>{prediction.bucket}</strong>
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="mt-1 text-wicket">
              {error}
            </p>
          ) : null}
          <History items={history} />
        </>
      )}
      <Leaderboard matchId={matchId} message={leaderboardMsg} userId={user?.id} />
    </div>
  );
}