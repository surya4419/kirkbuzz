// WebSocket client with gap recovery and reconnect (Requirements 8.2 to 8.10).
// WebSocket, fetch, timers, random and the event targets are injectable so Node can test it.
import { backoffDelay } from '../store/backoff.js';

export const MAX_GAP_ATTEMPTS = 5;
export const STATES = Object.freeze({
  CONNECTED: 'connected',
  RECONNECTING: 'reconnecting',
  DISCONNECTED: 'disconnected',
});

/**
 * @param {object} o
 * @param {string} o.matchId
 * @param {object} o.store                 createMatchStore() instance
 * @param {string} [o.wsBase]              e.g. 'wss://host' (no trailing slash)
 * @param {string} [o.apiBase]             e.g. '' or 'https://host'
 * @param {Function} [o.WebSocketImpl]
 * @param {Function} [o.fetchImpl]
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.timers]
 * @param {Function} [o.random]
 * @param {{addEventListener:Function, removeEventListener:Function}} [o.windowTarget]   fires 'online'
 * @param {{addEventListener:Function, removeEventListener:Function, visibilityState?:string}} [o.documentTarget]
 * @param {(state:string)=>void} [o.onState]
 * @param {(msg:object)=>void} [o.onMessage]   non-ball messages (chat, presence, ...)
 * @param {()=>void} [o.onCaughtUp]
 */
export function createWsClient(o) {
  const {
    matchId,
    store,
    wsBase = '',
    apiBase = '',
    WebSocketImpl = globalThis.WebSocket,
    fetchImpl = globalThis.fetch && globalThis.fetch.bind(globalThis),
    timers = { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis) },
    random = Math.random,
    windowTarget = globalThis.window,
    documentTarget = globalThis.document,
    onState = () => {},
    onMessage = () => {},
    onCaughtUp = () => {},
  } = o;

  let state = STATES.DISCONNECTED;
  let caughtUp = false;
  let ws = null;
  let attempt = 0; // failed reconnect attempts since last success
  let reconnectTimer = null;
  let stopped = true;
  let everConnected = false;
  let gapRunning = false;
  let gapRerun = false;
  let gapTimer = null;
  let gen = 0; // bumps on every new socket to ignore stale events

  const setState = (s) => {
    if (s === state) return;
    state = s;
    onState(s);
  };

  const isDown = () => !stopped && (!ws || ws.readyState === 2 || ws.readyState === 3) && state !== STATES.CONNECTED;
  const visibleNow = () => (documentTarget && documentTarget.visibilityState === 'hidden' ? 'hidden' : 'visible');

  function sendVisibility() {
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: 'visibility', visible: visibleNow() === 'visible' }));
      } catch {
        /* socket closing; the close handler reconnects */
      }
    }
  }

  function url() {
    return `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${store.lastSeq}`;
  }

  function connect() {
    if (stopped) return;
    if (reconnectTimer !== null) {
      timers.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    const my = ++gen;
    let sock;
    try {
      sock = new WebSocketImpl(url());
    } catch {
      scheduleReconnect();
      return;
    }
    ws = sock;
    sock.onopen = () => {
      if (my !== gen) return;
      attempt = 0;
      setState(STATES.CONNECTED);
      sendVisibility();
      if (everConnected) {
        caughtUp = false;
        runGapFill(); // reconnect: merge anything missed, then report caught-up
      } else {
        caughtUp = true;
        onCaughtUp();
      }
      everConnected = true;
    };
    sock.onmessage = (ev) => {
      if (my !== gen) return;
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ball') {
        if (store.ingest(msg) === 'gap') runGapFill();
      } else {
        onMessage(msg);
      }
    };
    sock.onclose = () => {
      if (my !== gen || stopped) return;
      ws = null;
      caughtUp = false;
      setState(STATES.RECONNECTING); // synchronous, well inside the 1 s limit
      scheduleReconnect();
    };
    sock.onerror = () => {
      /* onclose follows and handles the retry */
    };
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer !== null) return;
    setState(STATES.RECONNECTING);
    const ms = Math.round(backoffDelay(attempt, random()) * 1000);
    attempt += 1;
    reconnectTimer = timers.setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, ms);
  }

  async function fetchBalls() {
    const res = await fetchImpl(`${apiBase}/api/matches/${encodeURIComponent(matchId)}/balls?since=${store.lastSeq}`);
    if (!res || !res.ok) throw new Error('gap fetch failed');
    const body = await res.json();
    if (!body || !Array.isArray(body.balls)) throw new Error('bad gap response');
    return body.balls;
  }

  const sleep = (ms) =>
    new Promise((resolve) => {
      gapTimer = timers.setTimeout(() => {
        gapTimer = null;
        resolve();
      }, ms);
    });

  // Fetch missing balls and merge. At most MAX_GAP_ATTEMPTS tries, backing off between them.
  // The store is untouched until a response closes the whole gap (store.merge is atomic).
  async function runGapFill() {
    if (gapRunning) {
      gapRerun = true;
      return;
    }
    gapRunning = true;
    try {
      do {
        gapRerun = false;
        let ok = false;
        for (let i = 0; i < MAX_GAP_ATTEMPTS && !stopped; i++) {
          try {
            const balls = await fetchBalls();
            store.merge(balls);
            if (store.missing().length === 0) {
              ok = true;
              break;
            }
          } catch {
            /* fall through to retry */
          }
          if (stopped) return;
          setState(STATES.RECONNECTING);
          if (i < MAX_GAP_ATTEMPTS - 1) await sleep(Math.round(backoffDelay(i, random()) * 1000));
        }
        if (stopped) return;
        if (!ok) {
          // Give up on this socket: drop it so the reconnect flow runs a fresh catch-up.
          const s = ws;
          if (s) {
            ws = null;
            gen += 1;
            try {
              s.close();
            } catch {
              /* ignore */
            }
          }
          caughtUp = false;
          scheduleReconnect();
          return;
        }
        if (ws && ws.readyState === 1) setState(STATES.CONNECTED);
      } while (gapRerun || store.missing().length > 0);
      if (!caughtUp && ws && ws.readyState === 1) {
        caughtUp = true;
        onCaughtUp();
      }
    } finally {
      gapRunning = false;
    }
  }

  function kick() {
    if (isDown()) connect(); // bypasses any pending backoff delay
  }

  const onOnline = () => kick();
  const onVisibility = () => {
    if (visibleNow() === 'visible') kick();
    sendVisibility();
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      setState(STATES.RECONNECTING);
      windowTarget && windowTarget.addEventListener && windowTarget.addEventListener('online', onOnline);
      documentTarget && documentTarget.addEventListener && documentTarget.addEventListener('visibilitychange', onVisibility);
      connect();
    },
    stop() {
      stopped = true;
      gen += 1;
      if (reconnectTimer !== null) timers.clearTimeout(reconnectTimer);
      if (gapTimer !== null) timers.clearTimeout(gapTimer);
      reconnectTimer = gapTimer = null;
      windowTarget && windowTarget.removeEventListener && windowTarget.removeEventListener('online', onOnline);
      documentTarget && documentTarget.removeEventListener && documentTarget.removeEventListener('visibilitychange', onVisibility);
      const s = ws;
      ws = null;
      if (s) {
        try {
          s.close();
        } catch {
          /* ignore */
        }
      }
      setState(STATES.DISCONNECTED);
    },
    get state() {
      return state;
    },
    get caughtUp() {
      return caughtUp;
    },
  };
}
