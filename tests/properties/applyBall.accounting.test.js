import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { arbStateAndOutcome } from './generators.js';

describe('applyBall accounting properties', () => {
  // Feature: krikbuzz-live, Property 3: Ball accounting by outcome type
  // **Validates: Requirements 2.2, 2.3, 2.4, 2.5**
  it('Property 3: Ball accounting by outcome type', async () => {
    await fc.assert(
      fc.property(arbStateAndOutcome, ({ state, outcome }) => {
        const res = applyBall(state, outcome);
        expect(res.ok).toBe(true);
        const next = res.state;
        const r = outcome.runs ?? 0;
        const dRuns = next.runs - state.runs;
        const dExtras = next.extras.total - state.extras.total;
        const dLegal = next.legalBalls - state.legalBalls;
        const dWkts = next.wickets - state.wickets;
        const strikerId = state.striker;
        const dBatRuns = next.batters[strikerId].runs - state.batters[strikerId].runs;
        const bowlerBefore = state.bowlers[state.bowler];
        const bowlerAfter = next.bowlers[state.bowler];

        const dBowlerRuns = bowlerAfter.runs - bowlerBefore.runs;
        if (outcome.type === 'wide') {
          expect(dRuns).toBe(1 + r);
          expect(dExtras).toBe(1 + r);
          expect(dBatRuns).toBe(0);
          expect(dBowlerRuns).toBe(1 + r);
          expect(dLegal).toBe(0);
        } else if (outcome.type === 'noball') {
          expect(dRuns).toBe(1 + r);
          expect(dExtras).toBe(1);
          expect(dBatRuns).toBe(r);
          expect(dBowlerRuns).toBe(1 + r);
          expect(dLegal).toBe(0);
        } else if (outcome.type === 'bye' || outcome.type === 'legbye') {
          expect(dRuns).toBe(r);
          expect(dExtras).toBe(r);
          expect(dBatRuns).toBe(0);
          expect(dBowlerRuns).toBe(0);
          expect(dLegal).toBe(1);
        } else {
          expect(dLegal).toBe(1);
          expect(dExtras).toBe(0);
        }

        if (outcome.type === 'wicket') {
          expect(dWkts).toBe(1);
          expect(next.batters[strikerId].out).toBe(true);
          const dBowlerWkts = bowlerAfter.wickets - bowlerBefore.wickets;
          expect(dBowlerWkts).toBe(outcome.dismissal === 'runout' ? 0 : 1);
        } else {
          expect(dWkts).toBe(0);
        }
      }),
      { numRuns: 300 },
    );
  });
});
