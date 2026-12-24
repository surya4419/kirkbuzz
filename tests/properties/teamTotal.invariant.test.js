import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { arbInitialState, arbOutcome, arbValidState } from './generators.js';

const batterRuns = (s) => Object.values(s.batters).reduce((a, b) => a + b.runs, 0);
const extrasSum = (e) => e.wide + e.noball + e.bye + e.legbye;

function checkInvariant(s) {
  expect(s.runs).toBe(batterRuns(s) + s.extras.total);
  expect(s.extras.total).toBe(extrasSum(s.extras));
}

describe('team total invariant', () => {
  // Feature: krikbuzz-live, Property 2: Team total equals batter runs plus extras
  // **Validates: Requirements 2.13, 2.2, 2.3**
  it('Property 2: team total equals batter runs plus extras after every ball and never decreases', async () => {
    await fc.assert(
      fc.property(arbInitialState, fc.array(arbOutcome, { maxLength: 200 }), (init, outcomes) => {
        let s = init;
        checkInvariant(s);
        for (const o of outcomes) {
          if (s.status !== 'live') break;
          const r = applyBall(s, o);
          if (!r.ok) break;
          expect(r.state.runs).toBeGreaterThanOrEqual(s.runs);
          checkInvariant(r.state);
          s = r.state;
        }
      }),
      { numRuns: 200 },
    );
  });

  it('Property 2: invariant holds from arbitrary reachable states', async () => {
    await fc.assert(
      fc.property(arbValidState, fc.array(arbOutcome, { maxLength: 30 }), (start, outcomes) => {
        let s = start;
        checkInvariant(s);
        for (const o of outcomes) {
          const r = applyBall(s, o);
          if (!r.ok) break;
          expect(r.state.runs).toBeGreaterThanOrEqual(s.runs);
          checkInvariant(r.state);
          s = r.state;
        }
      }),
      { numRuns: 100 },
    );
  });
});
