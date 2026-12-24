import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { arbStateAndOutcome } from './generators.js';

describe('strike rotation properties', () => {
  // Feature: krikbuzz-live, Property 4: Strike rotation
  // **Validates: Requirements 2.8, 2.9**
  it('Property 4: Strike rotation - swap iff (odd runs run) XOR (sixth legal ball of an over)', async () => {
    await fc.assert(
      fc.property(arbStateAndOutcome, ({ state, outcome }) => {
        const res = applyBall(state, outcome);
        expect(res.ok).toBe(true);
        const after = res.state;

        const legal = outcome.type !== 'wide' && outcome.type !== 'noball';
        const runsRun = outcome.runs ?? 0;
        const oddRuns = runsRun % 2 === 1;
        const sixthLegal = legal && (state.legalBalls + 1) % 6 === 0;
        // When the innings ends on this ball no new over starts, so only the odd-runs term applies.
        const overSwap = sixthLegal && after.status !== 'ended';

        // Positions before rotation: a dismissed striker is replaced in place by the next batter.
        let striker = state.striker;
        if (outcome.type === 'wicket') {
          const ids = Object.keys(state.batters);
          striker = state.nextBatterIdx < ids.length ? ids[state.nextBatterIdx] : null;
        }
        const nonStriker = state.nonStriker;

        const shouldSwap = oddRuns !== overSwap; // XOR
        const expected = shouldSwap
          ? { striker: nonStriker, nonStriker: striker }
          : { striker, nonStriker };

        expect({ striker: after.striker, nonStriker: after.nonStriker }).toEqual(expected);
      }),
      { numRuns: 300 },
    );
  });
});
