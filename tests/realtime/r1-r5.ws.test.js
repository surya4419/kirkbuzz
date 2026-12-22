import { describe, it, expect, afterEach, vi } from 'vitest';
import http from 'node:http';
import WebSocket from 'ws';
import { createHub, PING_INTERVAL_MS } from '../../server/src/ws/hub.js';
import { createRingBuffer } from '../../server/src/ws/ringBuffer.js';

// R1-R5: WS_Gateway behaviour with real `ws` clients on an ephemeral port.
// Requirements: 7.6, 7.7, 7.8, 7.13, 7.16

const rec = (seq) => ({
  matchId: 'demo', seq, cycle: 1, innings: 1, over: 0, ball: 1, delivery: seq, legal: true,
  batter: 'f1', nonStriker: 'f2', bowler: 'c7', runs: 1, extras: 0, extraType: null,
  totalRuns: 1, wicket: false, dismissal: null,
  score: { runs: seq, wickets: 0, overs: '0.1', runRate: 6, target: null },
  commentary: 'x', commentarySource: 'library', timestamp: 1700000000000,
});

const cleanup = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanup.length) await cleanup.pop()();
});

/** Start a hub on an ephemeral port. `timers` captures the ping callback. */
async function startHub({ ringBalls = [], store, onError = () => {} } = {}) {
  const ring = createRingBuffer();
  ringBalls.forEach((b) => ring.push(b));
  const intervals = [];
  const timers = {
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
  };
  const hub = createHub({
    getRing: () => ring,
    store: store ?? { ballsSince: async () => [], maxSeq: async () => ring.latestSeq() ?? 0 },
    isKnownMatch: (id) => id === 'demo',
    timers,
    onError,
  });
  const server = http.createServer();
  const wss = hub.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  cleanup.push(async () => {
    hub.close();
    await new Promise((r) => server.close(r));
  });
  return { hub, ring, wss, port, intervals };
}

/** Connect a real client and record messages and the close event. */
function connect(port, query) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query ? `?${query}` : ''}`);
  const c = { ws, messages: [], closed: null, waiters: [] };
  ws.on('message', (d) => {
    c.messages.push(JSON.parse(d.toString()));
    c.waiters.forEach((w) => w());
  });
  ws.on('close', (code) => {
    c.closed = code;
    c.waiters.forEach((w) => w());
  });
  ws.on('error', () => {});
  c.seqs = () => c.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
  c.until = (pred, ms = 3000) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout waiting for client condition')), ms);
      const check = () => {
        if (pred()) { clearTimeout(t); resolve(); return true; }
        return false;
      };
      if (!check()) c.waiters.push(check);
    });
  cleanup.push(async () => ws.terminate());
  return c;
}

describe('R1 close code 1008', () => {
  it('R1 closes with 1008 for an unknown matchId and for a missing matchId', async () => {
    const { port } = await startHub();
    const unknown = connect(port, 'matchId=nope');
    const missing = connect(port);
    await unknown.until(() => unknown.closed !== null);
    await missing.until(() => missing.closed !== null);
    expect(unknown.closed).toBe(1008);
    expect(missing.closed).toBe(1008);
    expect(unknown.messages).toEqual([]);
  });

  it('R1 accepts a known matchId and keeps the socket open', async () => {
    const { port } = await startHub({ ringBalls: [rec(1), rec(2)] });
    const c = connect(port, 'matchId=demo&since=0');
    await c.until(() => c.seqs().length === 2);
    expect(c.seqs()).toEqual([1, 2]);
    expect(c.closed).toBeNull();
  });
});

describe('R2 close code 1011 on backlog failure', () => {
  it('R2 closes with 1011 when the backlog cannot be read from the store', async () => {
    const errors = [];
    const store = {
      maxSeq: async () => 50,
      ballsSince: async () => { throw new Error('db down'); },
    };
    const { port, hub } = await startHub({ store, onError: (e) => errors.push(e) });
    const c = connect(port, 'matchId=demo&since=0'); // empty ring, so the store is used
    await c.until(() => c.closed !== null);
    expect(c.closed).toBe(1011);
    expect(c.seqs()).toEqual([]);
    expect(errors[0].message).toBe('db down');
    expect(hub.viewerCount()).toBe(0);
  });
});

describe('R3 slow consumer termination', () => {
  it('R3 terminates a socket with bufferedAmount above 1,048,576 while other clients continue', async () => {
    const { port, hub, wss } = await startHub({ ringBalls: [rec(1)] });
    const slow = connect(port, 'matchId=demo&since=1');
    const fast = connect(port, 'matchId=demo&since=1');
    await vi.waitFor(() => expect(wss.clients.size).toBe(2));
    await vi.waitFor(() => expect(hub.viewerCount()).toBe(2));

    // Make the first server-side socket report a backed-up send buffer.
    const [serverSlow] = [...wss.clients];
    const terminate = vi.spyOn(serverSlow, 'terminate');
    Object.defineProperty(serverSlow, 'bufferedAmount', { value: 1_048_577, configurable: true });

    hub.broadcast('demo', rec(2));
    expect(terminate).toHaveBeenCalledTimes(1);
    hub.broadcast('demo', rec(3));

    await fast.until(() => fast.seqs().length === 2);
    expect(fast.seqs()).toEqual([2, 3]);
    expect(fast.closed).toBeNull();
    await vi.waitFor(() => expect(hub.viewerCount()).toBe(1));
    await slow.until(() => slow.closed !== null);
    expect(slow.seqs()).toEqual([]);
  });

  it('R3 keeps a socket exactly at the 1,048,576 limit', async () => {
    const { port, hub, wss } = await startHub({ ringBalls: [rec(1)] });
    const c = connect(port, 'matchId=demo&since=1');
    await vi.waitFor(() => expect(hub.viewerCount()).toBe(1));
    const [s] = [...wss.clients];
    Object.defineProperty(s, 'bufferedAmount', { value: 1_048_576, configurable: true });
    hub.broadcast('demo', rec(2));
    await c.until(() => c.seqs().length === 1);
    expect(c.closed).toBeNull();
  });
});

describe('R4 25-second ping', () => {
  it('R4 schedules the ping every 25 s and sends an application ping on each timer tick', async () => {
    const { port, hub, intervals } = await startHub({ ringBalls: [rec(1)] });
    expect(PING_INTERVAL_MS).toBe(25_000);
    expect(intervals).toHaveLength(1);
    expect(intervals[0].ms).toBe(25_000);

    const c = connect(port, 'matchId=demo&since=1');
    await vi.waitFor(() => expect(hub.viewerCount()).toBe(1));
    const pings = () => c.messages.filter((m) => m.type === 'ping');
    expect(pings()).toHaveLength(0);

    c.ws.on('pong', () => {});
    intervals[0].fn(); // the fake 25 s timer fires
    await c.until(() => pings().length === 1);
    await new Promise((r) => setTimeout(r, 30)); // real protocol pong round trip
    intervals[0].fn();
    await c.until(() => pings().length === 2);
    expect(c.closed).toBeNull(); // answered pong, so it is not terminated
  });

  it('R4 terminates a client that stops answering after two silent ping intervals', async () => {
    const { port, hub, wss, intervals } = await startHub({ ringBalls: [rec(1)] });
    const c = connect(port, 'matchId=demo&since=1');
    await vi.waitFor(() => expect(hub.viewerCount()).toBe(1));
    const [s] = [...wss.clients];
    s.removeAllListeners('pong');
    c.ws.pong = () => {};
    c.ws._receiver.removeAllListeners('ping'); // client never pongs
    for (let i = 0; i < 3; i++) intervals[0].fn();
    await c.until(() => c.closed !== null);
    expect(hub.viewerCount()).toBe(0);
  });
});

describe('R5 single serialisation', () => {
  it('R5 serialises a broadcast ball exactly once for any number of clients', async () => {
    const { port, hub } = await startHub({ ringBalls: [rec(1)] });
    const clients = Array.from({ length: 5 }, () => connect(port, 'matchId=demo&since=1'));
    await vi.waitFor(() => expect(hub.viewerCount()).toBe(5));

    const spy = vi.spyOn(JSON, 'stringify');
    hub.broadcast('demo', rec(2));
    const ballCalls = spy.mock.calls.filter(([v]) => v && v.type === 'ball');
    spy.mockRestore();
    expect(ballCalls).toHaveLength(1);

    await Promise.all(clients.map((c) => c.until(() => c.seqs().length === 1)));
    for (const c of clients) expect(c.seqs()).toEqual([2]);
  });
});
