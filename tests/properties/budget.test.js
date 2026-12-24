import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createBudget, dayKey } from '../../server/src/ai/budget.js';
import { createGeminiClient } from '../../server/src/ai/geminiClient.js';
import { createFakeClock } from '../../server/src/lib/clock.js';

// Feature: krikbuzz-live, Property 30: AI daily budget (spec section 10d)

const flush = () => new Promise((r) => setImmediate(r));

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

describe('Property 30: AI daily budget', () => {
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
