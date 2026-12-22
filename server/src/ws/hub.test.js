import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import * as fc from 'fast-check';
import { createHub } from './hub.js';
import { createRingBuffer } from './ringBuffer.js';
import { createPresence } from './presence.js';
import { normaliseSince, replayPlan } from './replay.js';
import { buildBallMessage } from './messages.js';

const rec = (seq) => ({
  matchId: 'demo', seq, cycle: 1, innings: 1, over: 0, ball: 1, delivery: seq, legal: true,
  batter: 'f1', nonStriker: 'f2', bowler: 'c7', runs: 1, extras: 0, extraType: null,
  totalRuns: 1, wicket: false, dismissal: null,
  score: { runs: seq, wickets: 0, overs: '0.1', runRate: 6, target: null },
  commentary: 'x', commentarySource: 'library', timestamp: 1700000000000,
});

function fakeSocket() {
  const s = new EventEmitter();
  s.readyState = 1;
  s.bufferedAmount = 0;
  s.sent = [];
  s.closed = null;
  s.terminated = false;
  s.send = (d) => s.sent.push(d);
  s.close = (code) => { s.closed = code; s.readyState = 3; };
  s.terminate = () => { s.terminated = true; s.readyState = 3; };
  s.ping = () => {};
  s.seqs = () => s.sent.map((d) => JSON.parse(d)).filter((m) => m.type === 'ball').map((m) => m.seq);
  return s;
}

function setup({ ringBalls = [], storeBalls = [], failStore = false } = {}) {
  const ring = createRingBuffer();
  ringBalls.forEach((b) => ring.push(b));
  const store = {
    ballsSince: async (_m, since) => {
      if (failStore) throw new Error('db');
      return storeBalls.filter((b) => b.seq > since);
    },
    maxSeq: async () => storeBalls.reduce((m, b) => Math.max(m, b.seq), 0),
  };
  const hub = createHub({
    getRing: () => ring, store, isKnownMatch: (id) => id === 'demo',
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  return { hub, ring };
}

describe('ball message', () => {
  it('has all required fields', () => {
    const m = buildBallMessage(rec(1));
    for (const k of ['type','seq','matchId','cycle','innings','over','ball','delivery','legal','batter','nonStriker','bowler','runs','extras','extraType','totalRuns','wicket','dismissal','score','commentary','commentarySource','timestamp'])
      expect(m).toHaveProperty(k);
    expect(buildBallMessage({ ...rec(1), commentarySource: 'bogus' }).commentarySource).toBe('template');
  });
});

describe('presence', () => {
  it('new sockets visible, hidden hides, remove deletes', () => {
    const p = createPresence();
    const a = {};
    expect(p.someoneWatching()).toBe(false);
    p.add(a);
    expect(p.someoneWatching()).toBe(true);
    p.setVisibility(a, 'hidden');
    expect(p.someoneWatching()).toBe(false);
    p.setVisibility(a, 'visible');
    p.remove(a);
    expect(p.someoneWatching()).toBe(false);
  });
});

describe('hub', () => {
  it('closes 1008 for unknown or missing match', async () => {
    const { hub } = setup();
    const a = fakeSocket(); const b = fakeSocket();
    await hub.onConnect(a, 'nope', '0');
    await hub.onConnect(b, null, '0');
    expect(a.closed).toBe(1008);
    expect(b.closed).toBe(1008);
    expect(a.sent).toEqual([]);
  });

  it('sends ring backlog then live balls; balls arriving during replay are not lost or duplicated', async () => {
    const { hub, ring } = setup({ ringBalls: [rec(1), rec(2), rec(3)] });
    const s = fakeSocket();
    const p = hub.onConnect(s, 'demo', '1');
    ring.push(rec(4)); hub.broadcast('demo', rec(4));
    await p;
    ring.push(rec(5)); hub.broadcast('demo', rec(5));
    expect(s.seqs()).toEqual([2, 3, 4, 5]);
  });

  it('falls back to store when ring does not cover; invalid since means latest', async () => {
    const { hub } = setup({ ringBalls: [rec(10)], storeBalls: [rec(5), rec(6), rec(7), rec(8), rec(9), rec(10)] });
    const s = fakeSocket();
    await hub.onConnect(s, 'demo', '4');
    expect(s.seqs()).toEqual([5, 6, 7, 8, 9, 10]);
    const t = fakeSocket();
    await hub.onConnect(t, 'demo', 'abc');
    expect(t.seqs()).toEqual([]);
  });

  it('closes 1011 on backlog failure', async () => {
    const { hub } = setup({ ringBalls: [rec(10)], failStore: true });
    const s = fakeSocket();
    await hub.onConnect(s, 'demo', '2');
    expect(s.closed).toBe(1011);
  });

  it('terminates slow sockets only, serialises once, ignores bad messages', async () => {
    const { hub } = setup({ ringBalls: [rec(1)] });
    const a = fakeSocket(); const b = fakeSocket();
    await hub.onConnect(a, 'demo', '1');
    await hub.onConnect(b, 'demo', '1');
    b.bufferedAmount = 1_048_577;
    hub.broadcast('demo', rec(2));
    expect(b.terminated).toBe(true);
    expect(a.seqs()).toEqual([2]);
    a.emit('message', Buffer.from('not json'));
    a.emit('message', Buffer.from(JSON.stringify({ type: 'visibility', state: 'hidden' })));
    expect(hub.someoneWatching()).toBe(false);
    a.emit('close');
    expect(hub.viewerCount()).toBe(0);
  });

  it('sends application ping and terminates after two missed pongs', async () => {
    const { hub } = setup({ ringBalls: [rec(1)] });
    const a = fakeSocket();
    await hub.onConnect(a, 'demo', '1');
    hub.tickPing();
    expect(a.sent.some((d) => JSON.parse(d).type === 'ping')).toBe(true);
    hub.tickPing();
    hub.tickPing();
    expect(a.terminated).toBe(true);
  });
});

describe('replay properties', () => {
  it('normaliseSince falls back to latest for bad values', () => {
    expect(normaliseSince(undefined, 7)).toBe(7);
    expect(normaliseSince('-1', 7)).toBe(7);
    expect(normaliseSince('1.5', 7)).toBe(7);
    expect(normaliseSince('9', 7)).toBe(7);
    expect(normaliseSince('3', 7)).toBe(3);
  });

  it('replayPlan is gapless, ascending and duplicate-free', () => {
    // Validates: Requirements 7.11, 7.12, 7.14
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 30 }), fc.integer({ min: 0, max: 30 }), fc.integer({ min: 0, max: 15 }), (latest, sinceRaw, overlap) => {
        const since = normaliseSince(sinceRaw, latest);
        const stored = Array.from({ length: latest }, (_, i) => ({ seq: i + 1 }));
        const liveStart = Math.max(1, latest - overlap + 1);
        const live = Array.from({ length: overlap + 3 }, (_, i) => ({ seq: liveStart + i }));
        const plan = replayPlan({ since: sinceRaw, latest, ballsInStore: stored, liveArrivals: live }).map((b) => b.seq);
        const lastLive = liveStart + overlap + 2;
        const top = Math.max(latest, lastLive);
        const expected = [];
        for (let s = since + 1; s <= top; s++) expected.push(s);
        expect(plan).toEqual(expected);
      }),
    );
  });
});
