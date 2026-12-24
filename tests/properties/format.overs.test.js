import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { formatOvers, runRate } from '../../server/src/engine/format.js';

describe('overs and run-rate formatting properties', () => {
  // Feature: krikbuzz-live, Property 8: Overs and run-rate formatting
  // **Validates: Requirements 2.6, 2.7**
  it('Property 8: Overs and run-rate formatting - overs string and 2-decimal run rate', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 120 }), fc.integer({ min: 0, max: 720 }), (legalBalls, runs) => {
        expect(formatOvers(legalBalls)).toBe(`${Math.floor(legalBalls / 6)}.${legalBalls % 6}`);

        const rr = runRate(runs, legalBalls);
        if (legalBalls > 0) {
          expect(rr).toMatch(/^\d+\.\d{2}$/);
          expect(rr).toBe(((runs * 6) / legalBalls).toFixed(2));
          expect(Math.abs(Number(rr) - (runs * 6) / legalBalls)).toBeLessThanOrEqual(0.005 + 1e-9);
        } else {
          expect(rr).toBe('0.00');
        }
      }),
      { numRuns: 200 },
    );
  });
});
