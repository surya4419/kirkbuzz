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
        setFetched((f) => ({ ...f, [scope]: Array.isArray(d?.entries) ? d.entries : [] }));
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
  return (
    <section aria-labelledby="lb-h" className="mt-6">
      <h2 id="lb-h" className="mb-2 font-display text-xl font-bold">
        Leaderboard
      </h2>
      <div role="group" aria-label="Leaderboard scope" className="mb-2 flex gap-2">
        {Object.keys(SCOPE_LABELS).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={scope === s}
            onClick={() => setScope(s)}
            className={`min-h-[44px] rounded border-2 px-4 font-bold ${
              scope === s ? 'border-accent bg-accent text-bg' : 'border-border'
            }`}
          >
            {SCOPE_LABELS[s]}
          </button>
        ))}
      </div>
      {rows == null && status === 'loading' ? (
        <StateView kind="loading" heading="Loading leaderboard…" />
      ) : rows == null && status === 'error' ? (
        <StateView kind="error" heading="Could not load the leaderboard" onRetry={() => setAttempt((n) => n + 1)} />
      ) : rows.length === 0 ? (
        <StateView kind="empty" heading="No points yet" />
      ) : (
        <ol data-testid="leaderboard" className="space-y-1">
          {rows.map((r) => (
            <li
              key={r.userId}
              aria-current={r.userId === userId ? 'true' : undefined}
              className={`flex items-center gap-3 rounded border border-border p-2 ${
                r.userId === userId ? 'border-2 border-accent font-bold' : ''
              }`}
            >
              <span className="w-8 text-right tabular-nums">{r.rank}</span>
              <span className="flex-1 truncate">{r.displayName}</span>
              <span className="tabular-nums">{r.points} pts</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * Predict tab. `windowMsg` is the latest `prediction_window` WS message and `leaderboardMsg`
 * the latest `leaderboard` message; both are held by the parent so they survive tab switches.
 */
export default function PredictTab({ matchId, windowMsg, leaderboardMsg }) {
  const { user, token } = useAuth();
  const signedIn = Boolean(token && user);
  const isAdmin = signedIn && user.role === 'admin';
  const [window, setWindow] = useState(null);
  const [prediction, setPrediction] = useState(null);
  const [locked, setLocked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [rateLimit, setRateLimit] = useState(null);
  const [loaded, setLoaded] = useState(!signedIn);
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

  // Initial window and own prediction.
  useEffect(() => {
    if (!signedIn || isAdmin) {
      setLoaded(true);
      return undefined;
    }
    const ctl = new AbortController();
    setLoaded(false);
    api(`/matches/${encodeURIComponent(matchId)}/predictions/me`, { signal: ctl.signal })
      .then((d) => {
        applyWindow(d?.window);
        setPrediction(d?.prediction ?? null);
        setLoaded(true);
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        if (e?.code === 'RATE_LIMITED' || e?.status === 429) setRateLimit(Number(e.retryAfter));
        setLoaded(true);
      });
    return () => ctl.abort();
  }, [matchId, signedIn, isAdmin, applyWindow]);

  // A new window announced over the WebSocket.
  useEffect(() => {
    if (!windowMsg || windowMsg.matchId !== matchId) return;
    applyWindow(windowMsg);
    setRateLimit(null);
  }, [windowMsg, matchId, applyWindow]);

  const submit = async (bucket) => {
    const body = predictionBody(window, bucket);
    if (!body) return;
    setSubmitting(true);
    setError(null);
    try {
      const d = await api(`/matches/${encodeURIComponent(matchId)}/predictions`, { method: 'POST', body });
      setPrediction({ over: d?.prediction?.over ?? body.over, bucket: d?.prediction?.bucket ?? bucket });
      setRateLimit(null);
    } catch (e) {
      if (e?.code === 'LOCKED') setLocked(true);
      else if (e?.code === 'DUPLICATE') setError('You already predicted this over.');
      else if (e?.code === 'RATE_LIMITED' || e?.status === 429) setRateLimit(Number(e.retryAfter));
      else setError(e?.message ?? 'Could not save your prediction');
    } finally {
      setSubmitting(false);
    }
  };

  const open = canPredict({ window, locked, prediction, submitting, signedIn });
  const isLocked = locked || !window;

  return (
    <div>
      <h2 className="mb-2 font-display text-xl font-bold">Predict the next over</h2>
      <p data-testid="predict-status" className="mb-2 font-bold">
        {statusText(window, locked)}
      </p>

      {!signedIn ? (
        <p className="mb-2">
          <Link to="/signin" className="underline">
            Sign in
          </Link>{' '}
          to predict how many runs the next over will bring.
        </p>
      ) : isAdmin ? (
        <p data-testid="predict-admin-note" className="mb-2">
          Admins control the simulator, so predictions are for fans only.
        </p>
      ) : !loaded ? (
        <StateView kind="loading" heading="Loading prediction window…" />
      ) : (
        <>
          {isLocked ? <StateView kind="locked" /> : null}
          {rateLimit !== null ? <StateView kind="rate-limited" retryAfter={rateLimit} /> : null}
          <div role="group" aria-label="Runs in the over" className="my-2 flex gap-2">
            {BUCKETS.map((b) => (
              <button
                key={b}
                type="button"
                disabled={!open}
                aria-pressed={prediction?.bucket === b}
                onClick={() => submit(b)}
                className={`min-h-[44px] flex-1 rounded border-2 px-4 font-bold disabled:opacity-60 ${
                  prediction?.bucket === b ? 'border-accent bg-accent text-bg' : 'border-border'
                }`}
              >
                {b}
              </button>
            ))}
          </div>
          {prediction ? (
            <p data-testid="my-prediction">
              Your prediction{window ? ` for over ${overLabel(prediction.over ?? window.over)}` : ''}:{' '}
              <strong>{prediction.bucket}</strong>
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="mt-1 text-wicket">
              {error}
            </p>
          ) : null}
        </>
      )}

      <Leaderboard matchId={matchId} message={leaderboardMsg} userId={user?.id} />
    </div>
  );
}
