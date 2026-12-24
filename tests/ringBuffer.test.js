import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createRingBuffer, fillRingBuffer } from '../server/src/ws/ringBuffer.js';
import { createBallStore } from '../server/src/models/Ball.js';

const balls = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ seq: from + i }));

describe('ring buffer', () => {
  it('discards the oldest on the 501st push', () => {
    const r = createRingBuffer();
    balls(1, 501).forEach((b) => r.push(b));
    expect(r.oldestSeq()).toBe(2);
    expect(r.latestSeq()).toBe(501);
  });

  it('since returns null when n + 1 < oldestSeq, else the tail', () => {
    const r = createRingBuffer(5);
    balls(1, 8).forEach((b) => r.push(b)); // holds 4..8
    expect(r.since(2)).toBeNull();
    expect(r.since(3).map((b) => b.seq)).toEqual([4, 5, 6, 7, 8]);
    expect(r.since(8)).toEqual([]);
  });

  it('property: since(n) equals the stored tail when covered', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 0, max: 45 }), (count, n) => {
        const r = createRingBuffer(10);
        balls(1, count).forEach((b) => r.push(b));
        const got = r.since(n);
        if (n + 1 < r.oldestSeq()) expect(got).toBeNull();
        else expect(got.map((b) => b.seq)).toEqual(balls(1, count).map((b) => b.seq).filter((s) => s > n));
      }),
    );
  });

  it('fills from the last 500 stored balls', async () => {
    const all = balls(1, 700);
    const fake = {
      find: () => {
        let lim = Infinity;
        const q = {
          sort: () => q,
          limit: (l) => ((lim = l), q),
          lean: async () => [...all].reverse().slice(0, lim),
        };
        return q;
      },
    };
    const r = await fillRingBuffer(createRingBuffer(), createBallStore(fake), 'm1');
    expect(r.oldestSeq()).toBe(201);
    expect(r.latestSeq()).toBe(700);
  });
});

describe('ball store', () => {
  it('maxSeq is 0 when empty and maps duplicate errors', async () => {
    const fake = {
      findOne: () => ({ sort: () => ({ lean: async () => null }) }),
      create: async () => {
        throw Object.assign(new Error('dup'), { code: 11000 });
      },
    };
    const s = createBallStore(fake);
    expect(await s.maxSeq('m1')).toBe(0);
    await expect(s.insertBall({})).rejects.toMatchObject({ code: 'DUPLICATE' });
  });
});
