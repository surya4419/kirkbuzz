import { WebSocketServer } from 'ws';
import { buildBallMessage, buildPingMessage } from './messages.js';
import { createPresence } from './presence.js';
import { normaliseSince } from './replay.js';

export const MAX_BUFFERED_BYTES = 1_048_576;
export const PING_INTERVAL_MS = 25_000;
const OPEN = 1;
const PAGE = 500;

/**
 * WS_Gateway hub. Dependencies are injectable for tests:
 *  - getRing(matchId): ring buffer (latestSeq, since) or undefined
 *  - store: { ballsSince, maxSeq }
 *  - isKnownMatch(matchId): boolean | Promise<boolean>
 *  - timers: { setInterval, clearInterval }
 *  - presence: Presence_Tracker
 */
export function createHub({
  getRing = () => undefined,
  store,
  isKnownMatch = () => false,
  timers = { setInterval, clearInterval },
  presence = createPresence(),
  path = '/ws',
  maxBufferedBytes = MAX_BUFFERED_BYTES,
  pingIntervalMs = PING_INTERVAL_MS,
  onError = () => {},
} = {}) {
  /** matchId -> Set<client state> */
  const subscribers = new Map();
  const clients = new Set();
  let wss = null;
  let pingTimer = null;

  function drop(client) {
    clients.delete(client);
    const set = subscribers.get(client.matchId);
    if (set) {
      set.delete(client);
      if (set.size === 0) subscribers.delete(client.matchId);
    }
    presence.remove(client.socket);
  }

  function kill(client) {
    drop(client);
    try {
      client.socket.terminate();
    } catch {
      /* already gone */
    }
  }

  /** Send a pre-serialised string; terminates slow consumers (Req 7.8). */
  function sendRaw(client, data) {
    const { socket } = client;
    if (socket.readyState !== OPEN) return false;
    if (socket.bufferedAmount > maxBufferedBytes) {
      kill(client);
      return false;
    }
    try {
      socket.send(data);
    } catch (err) {
      onError(err);
      kill(client);
      return false;
    }
    return true;
  }

  function sendTo(socket, message) {
    const client = [...clients].find((c) => c.socket === socket);
    if (client) sendRaw(client, JSON.stringify(message));
  }

  /** Serialise once, deliver to live sockets, buffer for replaying sockets. */
  function fanOut(matchId, data, seq) {
    const set = subscribers.get(matchId);
    if (!set) return;
    for (const client of [...set]) {
      if (client.phase === 'live') {
        if (seq != null && seq <= client.lastSentSeq) continue;
        if (sendRaw(client, data) && seq != null) client.lastSentSeq = seq;
      } else {
        client.buffered.push({ seq, data });
      }
    }
  }

  /** Called by the producer after the ball is persisted and pushed to the ring. */
  function broadcast(matchId, ballRecord) {
    fanOut(matchId, JSON.stringify(buildBallMessage(ballRecord)), ballRecord.seq);
  }

  /** Non-ball messages (chat, prediction_window, leaderboard, commentary, presence). */
  function broadcastMessage(matchId, message) {
    fanOut(matchId, JSON.stringify(message), null);
  }

  async function backlogFor(matchId, since) {
    const ring = getRing(matchId);
    const fromRing = ring ? ring.since(since) : null;
    if (fromRing) return fromRing;
    const out = [];
    let cursor = since;
    for (;;) {
      const page = await store.ballsSince(matchId, cursor, PAGE);
      for (const b of page) {
        out.push(b);
        cursor = b.seq;
      }
      if (page.length < PAGE) break;
    }
    return out;
  }

  async function onConnect(socket, matchId, sinceRaw) {
    let known = false;
    try {
      known = Boolean(matchId) && (await isKnownMatch(matchId));
    } catch (err) {
      onError(err);
    }
    if (!known) {
      socket.close(1008, 'unknown match');
      return;
    }
    if (socket.readyState !== OPEN) return;

    const client = {
      socket,
      matchId,
      phase: 'replaying',
      buffered: [],
      lastSentSeq: 0,
      alive: true,
      missed: 0,
    };
    // Subscribe first; live balls from now on are buffered.
    clients.add(client);
    let set = subscribers.get(matchId);
    if (!set) subscribers.set(matchId, (set = new Set()));
    set.add(client);
    presence.add(socket);

    socket.on('close', () => drop(client));
    socket.on('error', () => drop(client));
    socket.on('pong', () => {
      client.alive = true;
      client.missed = 0;
    });
    socket.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      // { type: 'visibility', visible: false } (spec section 24).
      if (msg && msg.type === 'visibility' && typeof msg.visible === 'boolean') {
        presence.setVisibility(socket, msg.visible ? 'visible' : 'hidden');
      }
    });

    try {
      const ring = getRing(matchId);
      const ringLatest = ring ? ring.latestSeq() : null;
      const latest = ringLatest ?? (await store.maxSeq(matchId));
      const since = normaliseSince(sinceRaw, latest);
      client.lastSentSeq = since;

      const backlog = await backlogFor(matchId, since);
      if (!clients.has(client)) return; // closed meanwhile

      // Synchronous from here: send backlog, flush buffer, go live.
      for (const b of backlog) {
        if (b.seq <= client.lastSentSeq) continue;
        if (!sendRaw(client, JSON.stringify(buildBallMessage(b)))) return;
        client.lastSentSeq = b.seq;
      }
      for (const item of client.buffered) {
        if (item.seq != null && item.seq <= client.lastSentSeq) continue;
        if (!sendRaw(client, item.data)) return;
        if (item.seq != null) client.lastSentSeq = item.seq;
      }
      client.buffered = [];
      client.phase = 'live';
    } catch (err) {
      onError(err);
      drop(client);
      try {
        socket.close(1011, 'backlog failed');
      } catch {
        /* ignore */
      }
    }
  }

  function tickPing() {
    for (const client of [...clients]) {
      if (!client.alive) {
        client.missed += 1;
        if (client.missed >= 2) {
          kill(client);
          continue;
        }
      }
      client.alive = false;
      if (!sendRaw(client, JSON.stringify(buildPingMessage()))) continue;
      try {
        client.socket.ping();
      } catch {
        /* ignore */
      }
    }
  }

  function startPing() {
    if (!pingTimer) pingTimer = timers.setInterval(tickPing, pingIntervalMs);
  }

  /** Handle a raw upgrade request. Only `path` is accepted. */
  function handleUpgrade(req, netSocket, head) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      netSocket.destroy();
      return;
    }
    if (url.pathname !== path) {
      netSocket.destroy();
      return;
    }
    const matchId = url.searchParams.get('matchId');
    const since = url.searchParams.get('since');
    wss.handleUpgrade(req, netSocket, head, (ws) => {
      onConnect(ws, matchId, since).catch((err) => {
        onError(err);
        try {
          ws.close(1011);
        } catch {
          /* ignore */
        }
      });
    });
  }

  function attach(httpServer) {
    wss = new WebSocketServer({ noServer: true });
    // Which hub instance accepted the socket (G1 diagnostics; same value as the HTTP X-Instance header).
    const instance = `w${process.env.WORKER_INDEX ?? 0}-${process.pid}`;
    wss.on('headers', (headers) => headers.push(`X-Instance: ${instance}`));
    httpServer.on('upgrade', handleUpgrade);
    startPing();
    return wss;
  }

  function close() {
    if (pingTimer) timers.clearInterval(pingTimer);
    pingTimer = null;
    for (const c of [...clients]) kill(c);
    if (wss) wss.close();
  }

  return {
    attach,
    broadcast,
    broadcastMessage,
    sendTo,
    onConnect,
    handleUpgrade,
    tickPing,
    startPing,
    close,
    presence,
    someoneWatching: () => presence.someoneWatching(),
    viewerCount: () => presence.count(),
  };
}
