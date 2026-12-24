import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { shouldRequestBatch, createLookAhead } from '../../server/src/ai/batcher.js';
import { createBudget, dayKey } from '../../server/src/ai/budget.js';
import { createGeminiClient } from '../../server/src/ai/geminiClient.js';
import { createSimulator } from '../../server/src/sim/simulator.js';
import { sampleOutcome } from '../../server/src/sim/sampler.js';
import { createFakeClock } from '../../server/src/lib/clock.js';

// Feature: krikbuzz-live, Property 30: Batching, presence and budget
// **Validates: Requirements 12.3, 12.4, 12.10, 12.11**

const flush = () => new Promise((r) => setImmediate(r));

function makeRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function makeStore() {
  const balls = [];
  return {
    balls,
    async insertBall(b) {
      balls.push(structuredClone(b));
    },
    async maxSeq() {
      return balls.length;
    },
    async lastBalls(_id, n) {
      return balls.slice(-n);
    },
  };
}

function makeUsageStore(initial = {}) {
  const counts = new Map(Object.entries(initial));
  const incs = new Map();
  return {
    incs,
    counts,
    get: async (day) => counts.get(day) ?? 0,
    inc: async (day) => {
      counts.set(day, (counts.get(day) ?? 0) + 1);
      incs.set(day, (incs.get(day) ?? 0) + 1);
    },
  };
}

describe('Property 30: Batching, presence and budget', () => {
  it('Property 30: shouldRequestBatch is true only when watching and ballsSinceLastBatch >= batchSize', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -2, max: 50 }),
        fc.integer({ min: -2, max: 50 }),
        fc.boolean(),
        (ballsSinceLastBatch, batchSize, watching) => {
          const got = shouldRequestBatch({ ballsSinceLastBatch, batchSize, watching });
          expect(got).toBe(watching && batchSize >= 1 && ballsSinceLastBatch >= batchSize);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('Property 30: simulator makes one Gemini call per batch of balls while watching and none while nobody watches', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 8 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 60 }),
        fc.integer({ min: 1, max: 2 ** 31 }),
        async (batch, timeline, seed) => {
          const rng = makeRng(seed);
          let calls = 0;
          const gemini = {
            generate: async () => {
              calls += 1;
              return { ok: false, reason: 'ERROR' };
            },
          };
          const lookAhead = createLookAhead({ drawOutcome: () => sampleOutcome(rng), gemini });
          let watching = false;
          let pending = null;
          const sim = createSimulator({
            store: makeStore(),
            rng,
            clock: createFakeClock(0),
            ballIntervalMs: 1000,
            onError: (e) => {
              throw e;
            },
            timers: {
              setTimeout: (fn) => {
                pending = fn;
                return 1;
              },
              clearTimeout: () => {},
            },
            lookAhead,
            presence: { someoneWatching: () => watching },
            commentaryBatch: batch,
          });
          await sim.start();

          // Reference model (look-ahead): `remaining` is the number of planned, unplayed balls.
          // A batch of `batch` balls is requested when watching and remaining <= floor(batch / 2).
          let remaining = 0;
          let expected = 0;
          for (let i = 0; i < timeline.length; i++) {
            watching = timeline[i];
            const before = calls;
            const fn = pending;
            pending = null;
            await fn();
            await flush();
            if (remaining > 0) remaining -= 1;
            const delta = calls - before;
            if (!watching) {
              expect(delta).toBe(0);
            }
            if (watching && remaining <= Math.floor(batch / 2)) {
              expect(delta).toBe(1); // exactly one call per batch
              expected += 1;
              remaining += batch;
            } else {
              expect(delta).toBe(0);
            }
            expect(lookAhead.planned.size).toBe(remaining); // pre-drawn outcomes are exactly the unplayed ones
            expect(remaining).toBeLessThanOrEqual(batch + Math.floor(batch / 2));
          }
          expect(calls).toBe(expected);
          if (timeline.every((w) => !w)) expect(calls).toBe(0);
          sim.stop();
        },
      ),
      { numRuns: 40 },
    );
  });

  const arbOp = fc.oneof(
    fc.constantFrom('ok', 'throw', 'empty').map((kind) => ({ op: 'call', kind })),
    fc.integer({ min: 1, max: 3 }).map((days) => ({ op: 'advance', days })),
  );

  it('Property 30: budget never exceeds the daily cap, returns BUDGET without a network call, resets next UTC day, records once per call', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 0, max: 86_399_999 }),
        fc.array(arbOp, { minLength: 1, maxLength: 40 }),
        async (cap, offset, ops) => {
          const DAY = 86_400_000;
          const clock = createFakeClock(Date.UTC(2025, 0, 10) + offset);
          const usage = makeUsageStore();
          const budget = createBudget({ cap, store: usage, clock });
          let kind = 'ok';
          const net = new Map(); // day -> network calls
          const transport = async () => {
            const d = dayKey(clock.now());
            net.set(d, (net.get(d) ?? 0) + 1);
            if (kind === 'throw') throw Object.assign(new Error('x'), { status: 500 });
            if (kind === 'empty') return '';
            return 'text';
          };
          const client = createGeminiClient({ getConfig: () => ({ GEMINI_API_KEY: 'k' }), transport, budget });
          const perDayCalls = new Map();
          for (const o of ops) {
            if (o.op === 'advance') {
              // jump to the start of a later UTC day
              clock.set((Math.floor(clock.now() / DAY) + o.days) * DAY + 1);
              continue;
            }
            kind = o.kind;
            const d = dayKey(clock.now());
            const before = net.get(d) ?? 0;
            const res = await client.generate({ purpose: 'commentary', prompt: 'p' });
            const after = net.get(d) ?? 0;
            if (before >= cap) {
              expect(res).toEqual({ ok: false, reason: 'BUDGET' });
              expect(after).toBe(before);
            } else {
              expect(after).toBe(before + 1);
              expect(res.reason).not.toBe('BUDGET');
            }
            perDayCalls.set(d, after);
            expect(after).toBeLessThanOrEqual(cap);
          }
          for (const [d, n] of net) {
            expect(n).toBeLessThanOrEqual(cap);
            expect(usage.incs.get(d) ?? 0).toBe(n); // exactly one record per network call, success or failure
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it('Property 30: concurrent tryReserve calls never exceed the cap', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 12 }),
        fc.integer({ min: 1, max: 30 }),
        async (cap, used, n) => {
          const clock = createFakeClock(Date.UTC(2025, 5, 1));
          const day = dayKey(clock.now());
          const budget = createBudget({ cap, store: makeUsageStore({ [day]: used }), clock });
          const results = await Promise.all(Array.from({ length: n }, () => budget.tryReserve(day)));
          expect(results.filter(Boolean).length).toBe(Math.min(n, Math.max(0, cap - used)));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Property 30: concurrent client calls never make more network calls than the cap', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 30 }), async (cap, n) => {
        const clock = createFakeClock(Date.UTC(2025, 5, 1));
        const usage = makeUsageStore();
        let network = 0;
        const client = createGeminiClient({
          getConfig: () => ({ GEMINI_API_KEY: 'k' }),
          transport: async () => {
            network += 1;
            await flush();
            return 'text';
          },
          budget: createBudget({ cap, store: usage, clock }),
        });
        const res = await Promise.all(Array.from({ length: n }, () => client.generate({ purpose: 'ask', prompt: 'p' })));
        expect(network).toBe(Math.min(n, cap));
        expect(res.filter((r) => r.reason === 'BUDGET').length).toBe(n - network);
        expect(usage.incs.get(dayKey(clock.now())) ?? 0).toBe(network);
      }),
      { numRuns: 50 },
    );
  });
});
