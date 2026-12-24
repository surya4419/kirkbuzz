import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createRingBuffer, RING_CAPACITY } from '../../server/src/ws/ringBuffer.js';

const contents = (r) => (r.size() === 0 ? [] : r.since(r.oldestSeq() - 1).map((b) => b.seq));

describe('Property 11: Ring buffer keeps the last 500', () => {
  /** **Validates: Requirements 7.17** */
  it('holds min(n, 500) most recent balls in order', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 1500 }), fc.integer({ min: 1, max: 10000 }), (n, first) => {
        const r = createRingBuffer();
        const all = Array.from({ length: n }, (_, i) => ({ seq: first + i }));
        all.forEach((b) => r.push(b));
        const expected = all.slice(-RING_CAPACITY).map((b) => b.seq);
        expect(r.size()).toBe(Math.min(n, RING_CAPACITY));
        expect(contents(r)).toEqual(expected);
        if (n > 0) {
          expect(r.latestSeq()).toBe(first + n - 1);
          expect(r.oldestSeq()).toBe(expected[0]);
        }
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 7.17** */
  it('the 501st push discards exactly the oldest', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 10000 }), (first) => {
        const r = createRingBuffer();
        for (let i = 0; i < RING_CAPACITY; i++) r.push({ seq: first + i });
        expect(r.oldestSeq()).toBe(first);
        r.push({ seq: first + RING_CAPACITY });
        expect(r.size()).toBe(RING_CAPACITY);
        expect(r.oldestSeq()).toBe(first + 1);
        expect(r.latestSeq()).toBe(first + RING_CAPACITY);
      }),
      { numRuns: 50 },
    );
  });
});
