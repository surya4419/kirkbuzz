import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createMatchStore } from '../../web/src/store/matchStore.js';

const ball = (seq) => ({ seq });
const isStrictlyAscending = (xs) => xs.every((s, i) => i === 0 || s > xs[i - 1]);

describe('Property 17: Client store merge', () => {
  /**
   * Feature: krikbuzz-live, Property 17: Client store merge
   * **Validates: Requirements 8.1, 8.3, 8.5**
   */
  it('Property 17: Client store merge - arbitrary order, duplicates and gaps, then gap fill', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 40 }), { maxLength: 80 }),
        (seqs) => {
          const store = createMatchStore();
          let prevLast = 0;
          for (const s of seqs) {
            const beforeBalls = store.balls;
            const beforeLast = store.lastSeq;
            const result = store.ingest(ball(s));
            if (s <= beforeLast) {
              expect(result).toBe('discarded');
              expect(store.balls).toEqual(beforeBalls);
              expect(store.lastSeq).toBe(beforeLast);
            }
            expect(store.lastSeq).toBeGreaterThanOrEqual(prevLast);
            prevLast = store.lastSeq;
            const stored = store.balls.map((b) => b.seq);
            expect(new Set(stored).size).toBe(stored.length);
            expect(isStrictlyAscending(stored)).toBe(true);
            expect(stored).toEqual(Array.from({ length: stored.length }, (_, i) => i + 1));
          }

          // Gap fill: server returns every Seq from the first to the highest received (duplicates included).
          const highest = seqs.length ? Math.max(...seqs) : 0;
          const fill = Array.from({ length: highest }, (_, i) => ball(i + 1));
          store.merge([...fill, ...fill.slice(0, 3)]);
          const stored = store.balls.map((b) => b.seq);
          expect(stored).toEqual(Array.from({ length: highest }, (_, i) => i + 1));
          expect(store.lastSeq).toBe(highest);
          expect(store.missing()).toEqual([]);
          expect(store.lastSeq).toBeGreaterThanOrEqual(prevLast);
        },
      ),
      { numRuns: 200 },
    );
  });
});
