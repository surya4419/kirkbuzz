import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { createWsClient } from '../api/ws.js';
import { createMatchStore } from '../store/matchStore.js';
import { createAnnouncer } from '../store/announcer.js';
import Announcer from '../components/Announcer.jsx';
import { mergeSummaries } from '../components/askHelpers.js';
import { mergeChat } from '../components/chatHelpers.js';
import LiveTab from '../components/LiveTab.jsx';
import OverTape from '../components/OverTape.jsx';
import ScoreBlock from '../components/ScoreBlock.jsx';
import StateView from '../components/StateView.jsx';
import { connectionKind } from '../components/stateKind.js';
import Tabs from '../components/Tabs.jsx';
import AskAssistant from '../components/AskAssistant.jsx';
import { currentCycleBalls, isLiveBall, startSeqFor } from './matchCentreHelpers.js';
import { isOffline, offlineMessage } from './offlineHelpers.js';

// Live is the default tab and stays eager. The other tabs load on first open.
const ScorecardTab = lazy(() => import('../components/ScorecardTab.jsx'));
const PredictTab = lazy(() => import('../components/PredictTab.jsx'));
const ChatTab = lazy(() => import('../components/ChatTab.jsx'));
const SummaryTab = lazy(() => import('../components/SummaryTab.jsx'));

const lazyPanel = (el) => <Suspense fallback={<StateView kind="loading" />}>{el}</Suspense>;

function wsBase() {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}`;
}

/**
 * Match centre. Guests may view matches, scorecards and balls.
 * Fetches the match, subscribes to the live stream and renders the score block, over tape and tabs.
 */
export default function MatchCentre() {
  const { id } = useParams();
  const [status, setStatus] = useState('loading');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [balls, setBalls] = useState([]);
  const [conn, setConn] = useState('reconnecting');
  const [caughtUp, setCaughtUp] = useState(false);
  const [tab, setTab] = useState('live');
  const [windowMsg, setWindowMsg] = useState(null);
  const [leaderboardMsg, setLeaderboardMsg] = useState(null);

  const [chatMsgs, setChatMsgs] = useState([]);
  const [details, setDetails] = useState(() => new Map()); // seq -> detailed AI commentary
  const addChat = useCallback((list) => setChatMsgs((cur) => mergeChat(cur, list)), []);

  const [summaries, setSummaries] = useState([]);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const [cachedAt, setCachedAt] = useState(null);
  const [fetchedAt, setFetchedAt] = useState(null);

  useEffect(() => {
    setWindowMsg(null);
    setLeaderboardMsg(null);
    setChatMsgs([]);
    setSummaries([]);
    const ctl = new AbortController();
    api(`/matches/${encodeURIComponent(id)}/summary`, { signal: ctl.signal })
      .then((d) => setSummaries((cur) => mergeSummaries(cur, d?.summaries ?? d?.summary)))
      .catch(() => {}); // 404 means no summary yet
    return () => ctl.abort();
  }, [id]);

  const announcer = useMemo(() => createAnnouncer(), [id]);
  useEffect(() => () => announcer.destroy(), [announcer]);

  useEffect(() => {
    const ctl = new AbortController();
    const meta = {};
    setStatus('loading');
    api(`/matches/${encodeURIComponent(id)}`, { signal: ctl.signal, meta })
      .then((d) => {
        setData(d);
        setCachedAt(meta.cachedAt ?? null);
        setFetchedAt(Date.now());
        setStatus('ready');
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        setError(e);
        setStatus('error');
      });
    return () => ctl.abort();
  }, [id, attempt]);

  // Browser connectivity. Coming back online refetches the scorecard.
  useEffect(() => {
    const up = () => {
      setOnline(true);
      setAttempt((n) => n + 1);
    };
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  // Live stream: store + ws client.
  useEffect(() => {
    if (status !== 'ready') return undefined;
    // Start at the current cycle, not seq 0: load its balls over REST, then the socket
    // connects with since=<last loaded seq> and only replays what was bowled in between.
    const startSeq = startSeqFor(data);
    const store = createMatchStore({ startSeq });
    let cancelled = false;
    setBalls([]);
    setCaughtUp(false);
    let announced = 0;
    let preloading = false; // balls fetched on page load are history: show them, do not announce them
    const unsub = store.subscribe(() => {
      const all = store.balls;
      setBalls(all);
      for (const b of all) {
        if (b.seq > announced) {
          announced = b.seq;
          if (!preloading && isLiveBall(b)) announcer.push(b);
        }
      }
    });
    const client = createWsClient({
      matchId: id,
      store,
      wsBase: wsBase(),
      onState: (s) => setConn(s),
      onCaughtUp: () => setCaughtUp(true),
      onMessage: (msg) => {
        if (msg.type === 'prediction_window') setWindowMsg(msg);
        else if (msg.type === 'leaderboard') setLeaderboardMsg(msg);
        else if (msg.type === 'chat') setChatMsgs((cur) => mergeChat(cur, [msg]));
        else if (msg.type === 'commentary' && Number.isInteger(msg.seq) && typeof msg.text === 'string') {
          setDetails((cur) => {
            const next = new Map(cur).set(msg.seq, msg.text);
            for (const k of next.keys()) {
              if (next.size <= 400) break; // keep the newest lines only
              next.delete(k);
            }
            return next;
          });
        }
        else if (msg.type === 'summary') setSummaries((cur) => mergeSummaries(cur, msg));
      },
    });
    api(`/matches/${encodeURIComponent(id)}/balls?since=${startSeq}`)
      .then((d) => {
        if (cancelled || !Array.isArray(d?.balls)) return;
        preloading = true;
        store.merge(d.balls);
        preloading = false;
      })
      .catch(() => {}) // the socket replays from startSeq instead
      .finally(() => {
        if (!cancelled) client.start();
      });
    return () => {
      cancelled = true;
      unsub();
      client.stop();
    };
    // data is read once per load; the scorecard refresh must not restart the stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, status, announcer]);

  // Refresh the state snapshot for the scorecard when new balls arrive while it is open.
  const lastSeq = balls[balls.length - 1]?.seq ?? 0;
  useEffect(() => {
    if (tab !== 'scorecard' || status !== 'ready' || lastSeq === 0) return undefined;
    const ctl = new AbortController();
    api(`/matches/${encodeURIComponent(id)}`, { signal: ctl.signal })
      .then((d) => setData(d))
      .catch(() => {});
    return () => ctl.abort();
  }, [tab, lastSeq, id, status]);

  // Refresh the snapshot (scorecard, result) when an innings or cycle changes.
  const phase = balls.length ? `${balls[balls.length - 1].cycle}:${balls[balls.length - 1].innings}` : '';
  useEffect(() => {
    if (status !== 'ready' || !phase) return undefined;
    const ctl = new AbortController();
    api(`/matches/${encodeURIComponent(id)}`, { signal: ctl.signal })
      .then((d) => setData(d))
      .catch(() => {});
    return () => ctl.abort();
  }, [phase, id, status]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (status === 'loading') return <StateView kind="loading" />;
  if (status === 'error' && isOffline({ onLine: online, networkError: error?.status === 0 })) {
    return (
      <StateView kind="empty" heading={offlineMessage({ offline: true, hasScorecard: false, lastUpdated: null })}>
        <Link to="/" className="mt-2 inline-flex items-center text-accent underline">
          Back to matches
        </Link>
      </StateView>
    );
  }
  if (status === 'error') {
    return (
      <StateView
        kind="error"
        heading={error?.status === 404 ? 'Match not found' : 'Could not load match'}
        onRetry={error?.status === 404 ? undefined : retry}
      >
        <p>{error?.message}</p>
        <Link to="/" className="mt-2 inline-flex items-center text-accent underline">
          Back to matches
        </Link>
      </StateView>
    );
  }

  const offlineText = offlineMessage({
    offline: isOffline({ onLine: online, cachedAt }),
    hasScorecard: data != null,
    lastUpdated: cachedAt ?? fetchedAt,
  });
  const shown = currentCycleBalls(balls);
  const newest = shown[shown.length - 1];
  const match = data?.match;
  const title = match?.teamA && match?.teamB ? `${match.teamA} vs ${match.teamB}` : id;
  const sameCycle = newest == null || data?.cycle == null || newest.cycle === data.cycle;
  const innings = sameCycle ? data?.innings ?? [] : [];
  const battingTeam = newest
    ? innings.find((i) => i.innings === newest.innings)?.battingTeam ?? (newest.innings === 1 ? match?.teamA : match?.teamB)
    : null;
  const result = sameCycle ? data?.result ?? null : null;
  const panels = {
    live: <LiveTab balls={shown} details={details} />,
    scorecard: lazyPanel(<ScorecardTab innings={innings} balls={shown} result={result} />),
    predict: lazyPanel(<PredictTab matchId={id} windowMsg={windowMsg} leaderboardMsg={leaderboardMsg} />),
    chat: lazyPanel(<ChatTab matchId={id} messages={chatMsgs} onMessages={addChat} />),
    summary: lazyPanel(<SummaryTab summaries={summaries} currentCycle={newest?.cycle ?? data?.cycle ?? null} />),
  };

  return (
    <section aria-labelledby="mc-h">
      <h1 id="mc-h" className="mb-2 font-display text-xl font-bold text-ink-muted">
        {title}
      </h1>
      <Announcer announcer={announcer} />
      {offlineText ? (
        <div className="mb-2" data-testid="offline-indicator">
          <StateView kind="reconnecting" heading={offlineText} />
        </div>
      ) : null}
      <ScoreBlock balls={shown} battingTeam={battingTeam} result={result} />
      <OverTape balls={shown} />
      <div className="my-2" data-testid="connection">
        {connectionKind(conn, caughtUp) ? <StateView kind={connectionKind(conn, caughtUp)} /> : null}
      </div>
      <Tabs panels={panels} active={tab} onChange={setTab} />
      <AskAssistant matchId={id} balls={shown} />
    </section>
  );
}