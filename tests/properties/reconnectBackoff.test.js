import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { backoffDelay } from '../../web/src/store/backoff.js';

describe('reconnect backoff properties', () => {
  // Feature: krikbuzz-live, Property 18: Reconnect backoff
  // **Validates: Requirements 8.6**
  it('Property 18: Reconnect backoff - base min(0.5*2^n, 10) with jitter factor in [0.8, 1.2]', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 }), fc.double({ min: 0, max: 1, noNaN: true }), (attempt, rand) => {
        const base = Math.min(0.5 * 2 ** attempt, 10);
        const d = backoffDelay(attempt, rand);
        expect(d).toBeGreaterThanOrEqual(base * 0.8 - 1e-9);
        expect(d).toBeLessThanOrEqual(base * 1.2 + 1e-9);
        expect(d).toBeLessThanOrEqual(12 + 1e-9);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: krikbuzz-live, Property 18: Reconnect backoff
  // **Validates: Requirements 8.6**
  it('Property 18: Reconnect backoff - attempt 0 is 0.5 s base, base is monotone and doubles to the cap', async () => {
    expect(backoffDelay(0, 0.5)).toBeCloseTo(0.5, 9);
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 }), (attempt) => {
        const a = backoffDelay(attempt, 0.5);
        const b = backoffDelay(attempt + 1, 0.5);
        expect(b).toBeGreaterThanOrEqual(a - 1e-9);
        expect(a).toBeCloseTo(Math.min(0.5 * 2 ** attempt, 10), 9);
        if (0.5 * 2 ** (attempt + 1) <= 10) expect(b).toBeCloseTo(a * 2, 9);
      }),
      { numRuns: 200 },
    );
  });
});
