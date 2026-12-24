// Feature: krikbuzz-live, Property 22: Scoring is idempotent (spec section 9, P7)
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createPredictionService } from '../../server/src/services/predictions.js';
import { BUCKETS, overRuns, scoreOver } from '../../server/src/services/scoring.js';
import { fakePredictions } from '../helpers/fakePredictions.js';

describe('Property 22: Scoring is idempotent', () => {
  it('repeated settlement scores each prediction once, equal to scoreOver of all runs in the over', async () => {
    const ball = fc.record({ runs: fc.integer({ min: 0, max: 6 }), extras: fc.integer({ min: 0, max: 2 }) }).map((b) => ({ ...b, totalRuns: b.runs + b.extras }));
    const users = fc.uniqueArray(fc.constantFrom('u1', 'u2', 'u3', 'u4', 'u5'), { maxLength: 5 });
    await fc.assert(
      fc.asyncProperty(users, fc.array(fc.constantFrom(...BUCKETS), { minLength: 5, maxLength: 5 }), fc.array(ball, { maxLength: 10 }), fc.integer({ min: 1, max: 5 }), async (ids, buckets, balls, repeats) => {
        const predictions = fakePredictions();
        for (const [i, userId] of ids.entries()) {
          await predictions.create({ userId, matchId: 'm1', cycle: 1, innings: 1, over: 4, bucket: buckets[i] });
        }
        // A prediction for another over must not be touched.
        await predictions.create({ userId: 'other', matchId: 'm1', cycle: 1, innings: 1, over: 5, bucket: '0-5' });
        const service = createPredictionService({ queue: { run: (_m, t) => t() }, loadEntry: async () => ({}), store: {}, predictions });
        const runs = overRuns(balls);
        expect(await service.settleOver('m1', 1, 1, 4, balls)).toBe(ids.length);
        const snapshot = JSON.stringify(predictions.rows);
        for (let i = 0; i < repeats; i++) expect(await service.settleOver('m1', 1, 1, 4, balls)).toBe(0);
        expect(JSON.stringify(predictions.rows)).toBe(snapshot);
        for (const r of predictions.rows) {
          if (r.over === 5) {
            expect(r.points).toBeNull();
            continue;
          }
          expect(r.points).toBe(scoreOver(r.bucket, runs));
          expect(r.actualRuns).toBe(runs);
        }
      }),
      { numRuns: 100 },
    );
  });
});
