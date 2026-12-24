import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { bucketOf, overRuns, scoreOver, BUCKETS } from '../../server/src/services/scoring.js';

// Feature: krikbuzz-live, Property 21: Over scoring
// **Validates: Requirements 9.7**

const arbDelivery = fc
  .record({ runs: fc.integer({ min: 0, max: 6 }), extras: fc.integer({ min: 0, max: 5 }) })
  .map((d) => ({ ...d, totalRuns: d.runs + d.extras }));
const arbBucket = fc.constantFrom(...BUCKETS);

describe('Property 21: Over scoring', () => {
  it('overRuns sums runs plus extras of every delivery (wides, no-balls, byes included)', async () => {
    await fc.assert(
      fc.property(fc.array(arbDelivery, { maxLength: 12 }), (ds) => {
        const expected = ds.reduce((s, d) => s + d.runs + d.extras, 0);
        expect(overRuns(ds)).toBe(expected);
        expect(overRuns(ds.map(({ runs, extras }) => ({ runs, extras })))).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });

  it('scores 10 for the containing bucket, 3 for adjacent, 0 otherwise', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 80 }), arbBucket, (runs, bucket) => {
        const actual = bucketOf(runs);
        const dist = Math.abs(BUCKETS.indexOf(actual) - BUCKETS.indexOf(bucket));
        const pts = scoreOver(bucket, runs);
        expect([0, 3, 10]).toContain(pts);
        expect(pts).toBe(dist === 0 ? 10 : dist === 1 ? 3 : 0);
      }),
      { numRuns: 100 },
    );
  });

  it('0-5 and 11+ are not adjacent; bucket boundaries are correct', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 11, max: 100 }), (low, high) => {
        expect(scoreOver('0-5', high)).toBe(0);
        expect(scoreOver('11+', low)).toBe(0);
        expect(scoreOver('6-10', low)).toBe(3);
        expect(scoreOver('6-10', high)).toBe(3);
      }),
      { numRuns: 100 },
    );
    expect([bucketOf(5), bucketOf(6), bucketOf(10), bucketOf(11)]).toEqual(['0-5', '6-10', '6-10', '11+']);
  });
});
