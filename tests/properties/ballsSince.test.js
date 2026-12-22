import { describe, it, expect } from 'vitest';
import request from 'supertest';
import * as fc from 'fast-check';
import { createApp } from '../../server/src/app.js';
import { ballsRouter } from '../../server/src/routes/balls.js';

const MAX = 2147483647;

function makeApp(all) {
  const match = { id: 'm1' };
  const matches = { findById: (id) => (id === 'm1' ? match : null) };
  const balls = { listSince: (id, since) => all.filter((b) => b.seq > since) };
  return createApp({ webDist: '.', apiRouters: [ballsRouter({ matches, balls })] });
}

describe('Property 14: Balls-since query', () => {
  it('returns exactly balls with seq > since, ascending (Validates: Requirements 5.6, 5.9)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { maxLength: 40 }),
        fc.integer({ min: 0, max: 520 }),
        async (seqs, since) => {
          const app = makeApp(seqs.map((seq) => ({ seq })));
          const res = await request(app).get(`/api/matches/m1/balls?since=${since}`);
          expect(res.status).toBe(200);
          const expected = seqs.filter((s) => s > since).sort((a, b) => a - b);
          expect(res.body.balls.map((b) => b.seq)).toEqual(expected);
        },
      ),
      { numRuns: 50 },
    );
  });

  it('returns an empty list when since >= max seq (Validates: Requirements 5.6)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 500 }), { maxLength: 20 }),
        fc.integer({ min: 500, max: MAX }),
        async (seqs, since) => {
          const app = makeApp(seqs.map((seq) => ({ seq })));
          const res = await request(app).get(`/api/matches/m1/balls?since=${since}`);
          expect(res.status).toBe(200);
          expect(res.body.balls).toEqual([]);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('rejects invalid since with 400 VALIDATION (Validates: Requirements 5.9)', async () => {
    const bad = fc.oneof(
      fc.integer({ min: 1, max: 1e6 }).map((n) => `-${n}`),
      fc.integer({ min: MAX + 1, max: Number.MAX_SAFE_INTEGER }).map(String),
      fc.stringMatching(/^[a-zA-Z]{1,8}$/),
      fc.tuple(fc.nat(1000), fc.nat(999)).map(([a, b]) => `${a}.${b}`),
      fc.constant(''),
    );
    const app = makeApp([{ seq: 1 }]);
    await fc.assert(
      fc.asyncProperty(bad, async (v) => {
        const res = await request(app).get('/api/matches/m1/balls').query({ since: v });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION');
      }),
      { numRuns: 40 },
    );
  });

  it('returns 404 NOT_FOUND for unknown match (Validates: Requirements 5.6)', async () => {
    const app = makeApp([{ seq: 1 }]);
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z0-9]{1,10}$/).filter((s) => s !== 'm1'),
        fc.integer({ min: 0, max: MAX }),
        async (id, since) => {
          const res = await request(app).get(`/api/matches/${id}/balls?since=${since}`);
          expect(res.status).toBe(404);
          expect(res.body.error.code).toBe('NOT_FOUND');
        },
      ),
      { numRuns: 25 },
    );
  });
});
