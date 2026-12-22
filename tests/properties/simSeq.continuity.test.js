import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createSimulator } from '../../server/src/sim/simulator.js';

// Feature: krikbuzz-live, Property 15: Seq continuity across cycles and restarts
// **Validates: Requirements 3.5, 3.6, 3.7, 3.8**

function makeStore() {
  const balls = [];
  let failNext = false;
  return {
    balls,
    failOnce() {
      failNext = true;
    },
    async insertBall(b) {
      if (failNext) {
        failNext = false;
        throw new Error('insert failed');
      }
      balls.push(structuredClone(b));
    },
    async maxSeq() {
      return balls.reduce((m, b) => Math.max(m, b.seq), 0);
    },
    async lastBalls(_id, n) {
      return balls.slice(-n);
    },
  };
}

function makeSim(store, seed) {
  let s = seed >>> 0 || 1;
  const rng = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  return createSimulator({
    store,
    rng,
    clock: { now: () => 0 },
    ballIntervalMs: 1000,
    onError: () => {},
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
  });
}

const arbAction = fc.constantFrom('ball', 'wicket', 'boundary', 'reset');
const arbPhase = fc.array(arbAction, { minLength: 1, maxLength: 80 });

describe('Property 15: Seq continuity across cycles and restarts', () => {
  it('Property 15: seq is gapless, never resets, and resumes at max+1 after restarts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPhase, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 1, max: 2 ** 31 }),
        async (phases, seed) => {
          const store = makeStore();
          let expected = 1;
          let maxCycle = 0;
          for (let p = 0; p < phases.length; p++) {
            const sim = makeSim(store, seed + p); // new simulator = restart
            for (const action of phases[p]) {
              const r = await sim.simulate('demo', action);
              if (action === 'reset') {
                expect(r.seq).toBe(expected - 1);
              } else {
                expect(r.seq).toBe(expected);
                expected += 1;
              }
            }
          }
          const seqs = store.balls.map((b) => b.seq);
          expect(seqs).toEqual(seqs.map((_, i) => i + 1));
          for (const b of store.balls) {
            expect(b.cycle).toBeGreaterThanOrEqual(maxCycle);
            maxCycle = b.cycle;
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it('Property 15: seq spans cycle rollovers without gaps', async () => {
    const store = makeStore();
    const sim = makeSim(store, 7);
    for (let i = 0; i < 45; i++) await sim.simulate('demo', 'wicket');
    const cycles = new Set(store.balls.map((b) => b.cycle));
    expect(cycles.size).toBeGreaterThan(1);
    expect(store.balls.map((b) => b.seq)).toEqual(store.balls.map((_, i) => i + 1));
  });

  it('Property 15: first seq is 1 when no balls exist', async () => {
    const store = makeStore();
    const r = await makeSim(store, 3).simulate('demo', 'ball');
    expect(r.seq).toBe(1);
  });

  it('Property 15: seq is unchanged after an insert failure', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 1, max: 5 }),
        async (before, after) => {
          const store = makeStore();
          const sim = makeSim(store, 11);
          for (let i = 0; i < before; i++) await sim.simulate('demo', 'ball');
          const broadcasts = [];
          store.failOnce();
          await expect(sim.simulate('demo', 'ball')).rejects.toThrow();
          expect(store.balls.length).toBe(before);
          expect(sim.peek('demo').nextSeq).toBe(before + 1);
          for (let i = 0; i < after; i++) {
            const r = await sim.simulate('demo', 'ball');
            expect(r.seq).toBe(before + 1 + i);
          }
          expect(broadcasts.length).toBe(0);
        },
      ),
      { numRuns: 30 },
    );
  });
});
