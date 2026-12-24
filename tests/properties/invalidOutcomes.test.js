import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { createInningsState, DISMISSALS } from '../../server/src/engine/state.js';
import { arbValidState, arbOutcome, BATTER_IDS } from './generators.js';

const expectRejected = (state, outcome, reason) => {
  const before = structuredClone(state);
  const r = applyBall(state, outcome);
  expect(r.ok).toBe(false);
  expect(typeof r.error.reason).toBe('string');
  expect(r.error.reason.length).toBeGreaterThan(0);
  if (reason) expect(r.error.reason).toBe(reason);
  expect(r.state).toEqual(before);
  expect(state).toEqual(before);
};

const badRuns = fc.oneof(
  fc.integer({ min: -1000, max: -1 }),
  fc.integer({ min: 7, max: 1000 }),
  fc.double({ noNaN: false }).filter((n) => !Number.isInteger(n)),
  fc.constantFrom('3', null, undefined, {}),
);

const arbInvalidOutcome = fc.oneof(
  // run values outside 0..6 for runs / wide / noball
  fc.record({ type: fc.constantFrom('runs', 'wide', 'noball'), runs: badRuns }),
  // bye with 0 runs or out of range
  fc.record({ type: fc.constant('bye'), runs: fc.oneof(fc.constant(0), badRuns) }),
  // unknown types
  fc.record({
    type: fc.string().filter((t) => !['runs', 'wide', 'noball', 'bye', 'legbye', 'wicket'].includes(t)),
    runs: fc.integer({ min: 0, max: 6 }),
  }),
  // invalid dismissals
  fc.record({
    type: fc.constant('wicket'),
    dismissal: fc.oneof(
      fc.string().filter((d) => !DISMISSALS.includes(d)),
      fc.constantFrom(null, undefined, 3),
    ),
    runs: fc.integer({ min: 0, max: 3 }),
  }),
  // wicket with invalid runs
  fc.record({
    type: fc.constant('wicket'),
    dismissal: fc.constantFrom(...DISMISSALS),
    runs: fc.oneof(fc.integer({ min: 4, max: 100 }), fc.integer({ min: -100, max: -1 })),
  }),
  // not an object
  fc.constantFrom(null, undefined, 5, 'runs'),
);

describe('invalid outcome properties', () => {
  // Feature: krikbuzz-live, Property 7: Invalid outcomes leave state unchanged
  // **Validates: Requirements 2.14, 2.15**
  it('Property 7: Invalid outcomes leave state unchanged (invalid runs, unknown types, dismissals, bye 0)', async () => {
    await fc.assert(
      fc.property(arbValidState, arbInvalidOutcome, (state, outcome) => {
        expectRejected(state, outcome);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 7: Invalid outcomes leave state unchanged (bye with 0 runs)', async () => {
    await fc.assert(
      fc.property(arbValidState, (state) => {
        expectRejected(state, { type: 'bye', runs: 0 }, 'INVALID_RUNS');
      }),
      { numRuns: 100 },
    );
  });

  it('Property 7: Invalid outcomes leave state unchanged (no bowler available)', async () => {
    const legalOutcome = arbOutcome.filter((o) => o.type !== 'wide' && o.type !== 'noball');
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 15 }), // overs already bowled by the lone bowler's teammates
        legalOutcome,
        fc.boolean(),
        (_n, finalBall, singleBowler) => {
          // Last ball of an over; the only possible next bowlers are the current one
          // (not allowed twice running) or capped bowlers.
          const state = createInningsState({
            battingOrder: [...BATTER_IDS],
            bowlerIds: singleBowler ? ['w1'] : ['w1', 'w2', 'w3'],
          });
          state.legalBalls = 5;
          if (!singleBowler) {
            state.bowlers.w2.legalBalls = 24;
            state.bowlers.w3.legalBalls = 24;
          }
          state.bowlers.w1.legalBalls = 5;
          expectRejected(state, finalBall, 'NO_BOWLER_AVAILABLE');
        },
      ),
      { numRuns: 100 },
    );
  });
});
