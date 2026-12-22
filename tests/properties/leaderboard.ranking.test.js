import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { rank } from '../../server/src/services/leaderboard.js';

const entriesArb = fc
  .uniqueArray(fc.integer({ min: 0, max: 400 }), { maxLength: 150 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          userId: fc.constant(`u${String(id).padStart(4, '0')}`),
          displayName: fc.string({ maxLength: 8 }),
          points: fc.integer({ min: 0, max: 6 }),
          createdAt: fc.integer({ min: 0, max: 5 }).map((n) => new Date(1_700_000_000_000 + n * 1000)),
        }),
      ),
    ),
  );

describe('leaderboard ordering and ranking properties', () => {
  // Feature: krikbuzz-live, Property 23: Leaderboard ordering and ranking
  // **Validates: Requirements 10.1, 10.2, 10.3**
  it('Property 23: Leaderboard ordering and ranking - order, shared lowest rank, cap, determinism, purity', () => {
    fc.assert(
      fc.property(entriesArb, fc.integer(), (entries, seed) => {
        const snapshot = JSON.stringify(entries);
        const out = rank(entries);
        expect(JSON.stringify(entries)).toBe(snapshot); // input not mutated

        expect(out.length).toBe(Math.min(entries.length, 100));

        const byId = new Map(entries.map((e) => [e.userId, e]));
        const full = [...entries].sort(
          (a, b) =>
            b.points - a.points ||
            a.createdAt - b.createdAt ||
            (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
        );
        // order: points desc, createdAt asc, userId asc
        expect(out.map((o) => o.userId)).toEqual(full.slice(0, out.length).map((e) => e.userId));

        out.forEach((o, i) => {
          const src = byId.get(o.userId);
          expect(o.points).toBe(src.points);
          // competition ranking: rank = 1 + number of entries with strictly more points
          const expected = 1 + entries.filter((e) => e.points > src.points).length;
          expect(o.rank).toBe(expected);
          if (i > 0) {
            expect(o.rank).toBeGreaterThanOrEqual(out[i - 1].rank);
            if (o.points === out[i - 1].points) expect(o.rank).toBe(out[i - 1].rank);
          }
        });

        // deterministic for any input order
        const shuffled = [...entries]
          .map((e, i) => ({ e, k: Math.sin(seed + i * 7919) }))
          .sort((a, b) => a.k - b.k)
          .map((x) => x.e);
        expect(rank(shuffled)).toEqual(out);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 23: example - points 5,5,1 rank 1,1,3', () => {
    const d = new Date(0);
    const out = rank([
      { userId: 'c', displayName: 'C', points: 1, createdAt: d },
      { userId: 'b', displayName: 'B', points: 5, createdAt: d },
      { userId: 'a', displayName: 'A', points: 5, createdAt: d },
    ]);
    expect(out.map((o) => [o.userId, o.rank])).toEqual([['a', 1], ['b', 1], ['c', 3]]);
  });
});
