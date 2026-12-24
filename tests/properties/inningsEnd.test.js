import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { arbInitialState, arbOutcome } from './generators.js';

const shouldEnd = (s) =>
  s.wickets >= 10 ||
  s.legalBalls >= 120 ||
  (s.innings === 2 && s.target != null && s.runs > s.target);

describe('innings end properties', () => {
  // Feature: krikbuzz-live, Property 6: Innings ends exactly on its terminal conditions
  // **Validates: Requirements 2.12, 2.14**
  it('Property 6: Innings ends exactly on its terminal conditions', async () => {
    await fc.assert(
      fc.property(
        arbInitialState,
        fc.array(arbOutcome, { minLength: 1, maxLength: 400 }),
        fc.array(arbOutcome, { minLength: 1, maxLength: 5 }),
        (init, outcomes, extra) => {
          let s = init;
          for (const o of outcomes) {
            if (s.status === 'ended') break;
            const r = applyBall(s, o);
            expect(r.ok).toBe(true);
            s = r.state;
            expect(s.status === 'ended').toBe(shouldEnd(s));
          }
          if (s.status === 'ended') {
            for (const o of extra) {
              const before = structuredClone(s);
              const r = applyBall(s, o);
              expect(r.ok).toBe(false);
              expect(r.error.reason).toBeTruthy();
              expect(r.state).toEqual(before);
              expect(s).toEqual(before);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
