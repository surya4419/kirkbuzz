import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { createWsClient } from '../api/ws.js';
import { createMatchStore } from '../store/matchStore.js';
import StateView from '../components/StateView.jsx';
import { pickStatusMatch, statusView } from './statusHelpers.js';

function wsBase() {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}`;
}

/**
 * Status page (Requirement 17.12). Shows the live connection state and the last Seq received.
 * It opens its own connection to a live match (else the first match). With no match it shows disconnected.
 */
export default function Status() {
  const [conn, setConn] = useState('disconnected');
  const [lastSeq, setLastSeq] = useState(0);
  const [matchId, setMatchId] = useState(null);

  useEffect(() => {
    let client = null;
    let unsub = null;
    let cancelled = false;
    const ctl = new AbortController();
    api('/matches', { signal: ctl.signal })
      .then((d) => {
        const id = pickStatusMatch(d?.matches);
        if (cancelled || !id) return;
        setMatchId(id);
        // Start from the newest Seq, so the socket sends only new balls instead of replaying the
        // whole kept history (tens of thousands of balls on a long-running server).
        return api(`/matches/${encodeURIComponent(id)}`, { signal: ctl.signal })
          .then((m) => (Number.isSafeInteger(m?.lastSeq) ? m.lastSeq : 0))
          .catch((e) => {
            if (e?.name === 'AbortError') throw e;
            return 0; // the socket replays from 0 instead
          })
          .then((startSeq) => {
            if (cancelled) return;
            const store = createMatchStore({ startSeq });
            setLastSeq(store.lastSeq);
            unsub = store.subscribe(() => setLastSeq(store.lastSeq));
            client = createWsClient({ matchId: id, store, wsBase: wsBase(), onState: setConn });
            client.start();
          });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      ctl.abort();
      if (unsub) unsub();
      if (client) client.stop();
    };
  }, []);

  const v = statusView(conn);
  return (
    <section aria-labelledby="st-h">
      <h1 id="st-h" className="mb-3 font-display text-2xl font-bold">
        Status
      </h1>
      <div data-testid="status-connection">
        <StateView kind={v.kind} heading={v.heading} />
      </div>
      <dl className="card mt-3 space-y-2" role="status" aria-live="polite">
        <div className="flex justify-between gap-2">
          <dt className="text-ink-muted">Connection</dt>
          <dd data-testid="status-state" className="font-semibold">{conn}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-ink-muted">Last seq</dt>
          <dd data-testid="status-lastseq" className="font-score text-lg tabular-nums">{lastSeq}</dd>
        </div>
        {matchId ? (
          <div className="flex justify-between gap-2">
            <dt className="text-ink-muted">Match</dt>
            <dd className="break-all">{matchId}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}