import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { arbInitialState, arbOutcome } from './generators.js';

describe('bowler selection properties', () => {
  // Feature: krikbuzz-live, Property 5: Bowler selection constraints
  // **Validates: Requirements 2.10, 2.11**
  it('Property 5: Bowler selection constraints', async () => {
    await fc.assert(
      fc.property(arbInitialState, fc.array(arbOutcome, { minLength: 150, maxLength: 400 }), (init, outcomes) => {
        let s = init;
        const legalByBowler = {};
        const overBowler = new Map(); // over index -> bowler
        for (const o of outcomes) {
          const r = applyBall(s, o);
          if (!r.ok) {
            if (r.error.reason === 'INNINGS_ENDED') break;
            continue;
          }
          const { ball } = r;
          if (ball.legal) legalByBowler[ball.bowler] = (legalByBowler[ball.bowler] ?? 0) + 1;
          if (overBowler.has(ball.over)) expect(overBowler.get(ball.over)).toBe(ball.bowler);
          else overBowler.set(ball.over, ball.bowler);
          s = r.state;
        }
        for (const n of Object.values(legalByBowler)) expect(n).toBeLessThanOrEqual(24);
        const overs = [...overBowler.keys()].sort((a, b) => a - b);
        for (const o of overs) {
          if (overBowler.has(o - 1)) expect(overBowler.get(o)).not.toBe(overBowler.get(o - 1));
        }
      }),
      { numRuns: 100 },
    );
  }, 60000);
});
