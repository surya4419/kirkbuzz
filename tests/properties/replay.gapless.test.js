import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import * as fc from 'fast-check';
import { createHub } from '../../server/src/ws/hub.js';
import { createRingBuffer } from '../../server/src/ws/ringBuffer.js';
import { normaliseSince } from '../../server/src/ws/replay.js';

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
  s.send = (d) => s.sent.push(d);
  s.close = () => { s.readyState = 3; };
  s.terminate = () => { s.readyState = 3; };
  s.ping = () => {};
  s.seqs = () => s.sent.map((d) => JSON.parse(d)).filter((m) => m.type === 'ball').map((m) => m.seq);
  return s;
}

/** 0 to latest + 10 (Property 9 generator). */
const arbSince = (latest) => fc.integer({ min: 0, max: latest + 10 });

const arbScenario = fc.integer({ min: 0, max: 40 }).chain((latest) =>
  fc.record({
    latest: fc.constant(latest),
    since: arbSince(latest),
    capacity: fc.integer({ min: 1, max: 50 }),
    duringReplay: fc.integer({ min: 0, max: 8 }), // arrive while the backlog is being built
    afterLive: fc.integer({ min: 0, max: 8 }), // arrive once the socket is live
    asString: fc.boolean(),
    storeFirst: fc.boolean(), // inject during the store query instead of the ring lookup
  }),
);

describe('Property 9: Gapless replay for any since', () => {
  it('Feature: krikbuzz-live, Property 9: sent seqs are consecutive from since\'+1, no gaps or duplicates', async () => {
    // Validates: Requirements 7.11, 7.12, 7.14, 19.7
    await fc.assert(
      fc.asyncProperty(arbScenario, async ({ latest, since, capacity, duringReplay, afterLive, asString, storeFirst }) => {
        const stored = Array.from({ length: latest }, (_, i) => rec(i + 1));
        const ring = createRingBuffer(capacity);
        stored.forEach((b) => ring.push(b));
        let next = latest + 1;
        let injected = false;

        const arrive = (n) => {
          for (let i = 0; i < n; i++) {
            const b = rec(next++);
            stored.push(b); // persisted, then ring, then broadcast (producer order)
            ring.push(b);
            hub.broadcast('demo', b);
          }
        };
        const injectOnce = () => {
          if (injected) return;
          injected = true;
          arrive(duringReplay);
        };

        let ringCalls = 0;
        const hub = createHub({
          getRing: () => {
            ringCalls += 1;
            if (ringCalls === 2 && !storeFirst) injectOnce();
            return ring;
          },
          store: {
            maxSeq: async () => stored.reduce((m, b) => Math.max(m, b.seq), 0),
            ballsSince: async (_m, s) => {
              const page = stored.filter((b) => b.seq > s);
              await Promise.resolve();
              if (storeFirst) injectOnce();
              return page;
            },
          },
          isKnownMatch: async (id) => id === 'demo',
          timers: { setInterval: () => 1, clearInterval: () => {} },
        });

        const socket = fakeSocket();
        const rawSince = asString ? String(since) : since;
        await hub.onConnect(socket, 'demo', rawSince);
        injectOnce(); // the replay finished without a hook firing
        arrive(afterLive);

        const start = normaliseSince(rawSince, latest);
        const total = next - 1;
        const expected = [];
        for (let s = start + 1; s <= total; s++) expected.push(s);
        expect(socket.seqs()).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});
