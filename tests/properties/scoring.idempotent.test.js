import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createPredictionService } from '../../server/src/services/predictions.js';
import { BUCKETS, overRuns, scoreOver } from '../../server/src/services/scoring.js';

function makeFakes(rows, balls) {
  const docs = rows.map((r, i) => ({ _id: `p${i}`, matchId: 'm1', cycle: 1, innings: 1, over: 3, scored: false, points: 0, ...r }));
  const totals = new Map();
  const predictions = {
    async find(f) {
      return docs.filter((d) => d.matchId === f.matchId && d.innings === f.innings && d.over === f.over && d.scored === f.scored && (f.cycle == null || d.cycle === f.cycle));
    },
    async markScored(id, points) {
      const d = docs.find((x) => x._id === id && x.scored === false);
      if (!d) return 0;
      d.scored = true;
      d.points = points;
      return 1;
    },
  };
  const users = {
    async addPoints(userId, points) {
      totals.set(userId, (totals.get(userId) ?? 0) + points);
    },
  };
  const store = { async lastBalls() { return balls; } };
  const service = createPredictionService({ queue: { run: (_m, t) => t() }, loadEntry: async () => ({}), store, predictions, users });
  return { docs, totals, service };
}

describe('Property 22: Scoring is idempotent', () => {
  it('repeated settlement awards points once, equal to scoreOver, and sets scored', async () => {
    const ball = fc.record({ innings: fc.constant(1), over: fc.constant(3), cycle: fc.constant(1), runs: fc.integer({ min: 0, max: 6 }), extras: fc.integer({ min: 0, max: 2 }) });
    const row = fc.record({ userId: fc.constantFrom('u1', 'u2', 'u3', 'u4'), bucket: fc.constantFrom(...BUCKETS) });
    await fc.assert(
      fc.asyncProperty(
        fc.array(row, { maxLength: 8 }),
        fc.array(ball, { maxLength: 8 }),
        fc.integer({ min: 1, max: 5 }),
        async (rows, balls, repeats) => {
          const { docs, totals, service } = makeFakes(rows, balls);
          const runs = overRuns(balls);
          const first = await service.settleOver('m1', 1, 3, 1);
          expect(first).toBe(rows.length);
          const snapshot = new Map(totals);
          for (let i = 0; i < repeats; i++) expect(await service.settleOver('m1', 1, 3, 1)).toBe(0);
          expect(new Map(totals)).toEqual(snapshot);
          const expected = new Map();
          for (const d of docs) {
            expect(d.scored).toBe(true);
            expect(d.points).toBe(scoreOver(d.bucket, runs));
            if (d.points > 0) expected.set(d.userId, (expected.get(d.userId) ?? 0) + d.points);
          }
          expect(new Map(totals)).toEqual(expected);
        },
      ),
      { numRuns: 100 },
    );
  });
});
