import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import StateView from './StateView.jsx';
import SummaryCard from './SummaryCard.jsx';
import { MAX_ASK, askCounterText, canAsk, missingEvidence, pickEvidence, sinceForEvidence } from './askHelpers.js';

function ProofView({ matchId, evidence, balls, names }) {
  const [fetched, setFetched] = useState([]);
  const [status, setStatus] = useState('ready');
  const [attempt, setAttempt] = useState(0);
  const missing = missingEvidence(evidence, balls);
  const needFetch = missing.length > 0;

  useEffect(() => {
    if (!needFetch) return undefined;
    const ctl = new AbortController();
    setStatus('loading');
    api(`/matches/${encodeURIComponent(matchId)}/balls?since=${sinceForEvidence(evidence)}`, { signal: ctl.signal })
      .then((d) => {
        setFetched(Array.isArray(d?.balls) ? d.balls : []);
        setStatus('ready');
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setStatus('error');
      });
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, evidence, needFetch, attempt]);

  if (needFetch && status === 'loading') return <StateView kind="loading" heading="Loading balls…" />;
  if (needFetch && status === 'error') {
    return <StateView kind="error" heading="Could not load the balls" onRetry={() => setAttempt((n) => n + 1)} />;
  }
  const list = pickEvidence(evidence, [...balls, ...fetched]);
  if (list.length === 0) return <StateView kind="empty" heading="No balls to show" />;
  return (
    <ol aria-label="Balls behind this answer" data-testid="proof-list" className="space-y-1">
      {list.map((b) => (
        <li key={b.seq} data-seq={b.seq} className="rounded border border-border p-2">
          <span className="text-sm text-ink-muted">
            {b.over}.{b.ball} · {names[b.bowler] ?? b.bowler} to {names[b.batter] ?? b.batter}
          </span>
          <p>{b.commentary}</p>
        </li>
      ))}
    </ol>
  );
}

/** Ask tab: question input, answer card, proof view, plus the latest innings summary. */
export default function AskTab({ matchId, balls = [], names = {}, summary = null }) {
  const { user, token } = useAuth();
  const signedIn = Boolean(token && user);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [rateLimit, setRateLimit] = useState(null);
  const [result, setResult] = useState(null);
  const [proof, setProof] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (sending || !canAsk(text)) return;
    setSending(true);
    setError(null);
    setRateLimit(null);
    try {
      const d = await api(`/matches/${encodeURIComponent(matchId)}/ask`, { method: 'POST', body: { question: text.trim() } });
      setResult({
        answer: String(d?.answer ?? ''),
        grounded: Boolean(d?.grounded),
        evidence: Array.isArray(d?.evidence) ? d.evidence : [],
      });
      setProof(false);
    } catch (err) {
      if (err?.code === 'RATE_LIMITED' || err?.status === 429) setRateLimit(Number(err.retryAfter));
      else setError(err?.message ?? 'Could not get an answer');
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <h2 className="mb-2 font-display text-xl font-bold">Ask the match</h2>
      <SummaryCard summary={summary} />
      {!signedIn ? (
        <p>
          <Link to="/signin" className="underline">
            Sign in
          </Link>{' '}
          to ask questions about this match.
        </p>
      ) : (
        <form onSubmit={submit}>
          {rateLimit !== null ? <StateView kind="rate-limited" retryAfter={rateLimit} /> : null}
          <label htmlFor="ask-input" className="block font-bold">
            Question
          </label>
          <div className="flex gap-2">
            <input
              id="ask-input"
              type="text"
              value={text}
              maxLength={MAX_ASK}
              onChange={(e) => setText(e.target.value)}
              autoComplete="off"
              aria-describedby="ask-count"
              className="min-h-[44px] flex-1 rounded border-2 border-border bg-bg px-2"
            />
            <button
              type="submit"
              disabled={sending || !canAsk(text)}
              className="min-h-[44px] rounded border-2 border-accent px-4 font-bold disabled:opacity-60"
            >
              Ask
            </button>
          </div>
          <p id="ask-count" data-testid="ask-count" className="text-sm text-ink-muted">
            {askCounterText(text)}
          </p>
          {error ? (
            <div className="mt-2">
              <StateView kind="error" heading="Could not get an answer">
                {error}
              </StateView>
            </div>
          ) : null}
        </form>
      )}
      {result ? (
        <div data-testid="answer-card" className="mt-3 rounded border-2 border-border bg-surface p-3">
          <p>{result.answer}</p>
          {result.evidence.length > 0 ? (
            <>
              <button
                type="button"
                aria-expanded={proof}
                onClick={() => setProof((p) => !p)}
                className="mt-2 min-h-[44px] rounded border-2 border-accent px-4 font-bold text-accent"
              >
                {proof ? 'Hide the balls' : 'See the balls'}
              </button>
              {proof ? (
                <div className="mt-2">
                  <ProofView matchId={matchId} evidence={result.evidence} balls={balls} names={names} />
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
