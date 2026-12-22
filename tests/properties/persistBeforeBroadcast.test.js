import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createSimulator } from '../../server/src/sim/simulator.js';
import { createSeededRng } from '../../server/src/lib/rng.js';
import { createFakeClock } from '../../server/src/lib/clock.js';

function setup(seed) {
  const events = []; // 'insert:<seq>' on completed insert, 'broadcast:<seq>'
  const stored = [];
  const broadcasts = [];
  let failNext = false;
  const store = {
    maxSeq: async () => stored.length,
    lastBalls: async () => stored.slice(),
    insertBall: async (rec) => {
      await Promise.resolve();
      if (failNext) throw new Error('insert failed');
      stored.push(rec);
      events.push(`insert:${rec.seq}`);
    },
  };
  const broadcast = (id, rec) => {
    broadcasts.push(rec);
    events.push(`broadcast:${rec.seq}`);
  };
  const sim = createSimulator({
    store,
    broadcast,
    rng: createSeededRng(seed),
    clock: createFakeClock(1000),
    onError: () => {},
  });
  return { sim, stored, broadcasts, events, setFail: (v) => (failNext = v) };
}

describe('persist before broadcast', () => {
  // Feature: krikbuzz-live, Property 12: Persist before broadcast
  // **Validates: Requirements 7.4, 7.5, 3.6**
  it('Property 12: broadcast iff insert succeeded, after it; failure leaves state and Seq unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 2 ** 31 }),
        fc.array(
          fc.record({
            fail: fc.boolean(),
            action: fc.constantFrom('ball', 'wicket', 'boundary'),
          }),
          { minLength: 1, maxLength: 40 },
        ),
        async (seed, steps) => {
          const { sim, stored, broadcasts, events, setFail } = setup(seed);
          for (const { fail, action } of steps) {
            const before = sim.peek('demo');
            const snap = before && { state: before.state, nextSeq: before.nextSeq, cycle: before.cycle };
            const storedBefore = stored.length;
            const bcBefore = broadcasts.length;
            setFail(fail);
            let threw = false;
            let result;
            try {
              result = await sim.simulate('demo', action);
            } catch {
              threw = true;
            }
            const after = sim.peek('demo');
            if (fail) {
              expect(threw).toBe(true);
              expect(stored.length).toBe(storedBefore);
              expect(broadcasts.length).toBe(bcBefore);
              if (snap) {
                expect(after.state).toBe(snap.state);
                expect(after.nextSeq).toBe(snap.nextSeq);
                expect(after.cycle).toBe(snap.cycle);
              }
            } else {
              expect(threw).toBe(false);
              expect(stored.length).toBe(storedBefore + 1);
              expect(broadcasts.length).toBe(bcBefore + 1);
              expect(broadcasts[broadcasts.length - 1]).toBe(stored[stored.length - 1]);
              expect(result.seq).toBe(stored.length);
            }
          }
          // Every broadcast is immediately preceded by its own completed insert;
          // seqs are gapless, so failed inserts consumed no Seq.
          expect(events.length).toBe(stored.length * 2);
          stored.forEach((rec, i) => {
            expect(rec.seq).toBe(i + 1);
            expect(events[2 * i]).toBe(`insert:${rec.seq}`);
            expect(events[2 * i + 1]).toBe(`broadcast:${rec.seq}`);
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
