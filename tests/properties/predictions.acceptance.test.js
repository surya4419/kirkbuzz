// Feature: krikbuzz-live, Property 20: Prediction acceptance and locking (spec section 9)
// States are real engine states reached by playing random deliveries, and the expected
// open over is computed here from the deliveries themselves, not from engine internals.
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { predictionsRouter } from '../../server/src/routes/predictions.js';
import { createPredictionService } from '../../server/src/services/predictions.js';
import { createMatchQueue } from '../../server/src/sim/matchQueue.js';
import { BUCKETS } from '../../server/src/services/scoring.js';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { newInningsState } from '../../server/src/sim/roster.js';
import { arbOutcome } from './generators.js';
import { fakePredictions } from '../helpers/fakePredictions.js';

const SECRET = 'test-secret-predictions';
const MATCH = 'demo';
const tokenFor = (id) => jwt.sign({ sub: id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

/** Play outcomes from a fresh innings; track completed overs and deliveries in the current over. */
function play(innings, outcomes) {
  let state = newInningsState(innings, innings === 2 ? 400 : null); // a target that is never reached
  let completed = 0;
  let inOver = 0;
  for (const o of outcomes) {
    const r = applyBall(state, o);
    if (!r.ok) continue;
    state = r.state;
    if (r.ball.legal && r.ball.ball === 6) {
      completed += 1;
      inOver = 0;
    } else inOver += 1;
  }
  return { state, completed, inOver };
}

/** Section 9, written out: { innings, over } that is open now (1-based). */
function expectedWindow({ state, completed, inOver }) {
  const next = state.innings === 1 ? { innings: 2, over: 1, cycleStep: 0 } : { innings: 1, over: 1, cycleStep: 1 };
  if (state.status === 'ended') return next;
  const over = completed + 1 + (inOver > 0 ? 1 : 0);
  return over > 20 ? next : { innings: state.innings, over, cycleStep: 0 };
}

function setup(entry) {
  const users = new Map([
    ['fan1', { id: 'fan1', role: 'fan' }],
    ['admin1', { id: 'admin1', role: 'admin' }],
  ]);
  const predictions = fakePredictions();
  const service = createPredictionService({
    queue: createMatchQueue(),
    loadEntry: async () => entry,
    store: { lastBalls: async () => [] },
    predictions,
  });
  const app = createApp({
    webDist: '.',
    apiRouters: [
      predictionsRouter({
        predictions: service,
        users: { findById: async (id) => users.get(id) ?? null },
        secret: SECRET,
        isKnownMatch: (id) => id === MATCH,
      }),
    ],
  });
  const post = (body, token = tokenFor('fan1')) => {
    const r = request(app).post(`/api/matches/${MATCH}/predictions`);
    return (token ? r.set('Authorization', `Bearer ${token}`) : r).send(body);
  };
  return { post, rows: predictions.rows, service };
}

const playedArb = fc.record({
  innings: fc.integer({ min: 1, max: 2 }),
  outcomes: fc.array(arbOutcome, { maxLength: 140 }),
  cycle: fc.integer({ min: 1, max: 3 }),
});
const bucketArb = fc.constantFrom(...BUCKETS);
// Several supertest requests per run; give each property room under full-suite load.
const PROPERTY_TIMEOUT_MS = 60_000;

describe('Property 20: Prediction acceptance and locking', () => {
  it('accepts only the open over (1-based); current, past and future overs are 409 LOCKED', async () => {
    await fc.assert(
      fc.asyncProperty(playedArb, bucketArb, fc.integer({ min: 1, max: 22 }), async (p, bucket, over) => {
        const played = play(p.innings, p.outcomes);
        const w = expectedWindow(played);
        const { post, rows } = setup({ state: played.state, cycle: p.cycle });
        const res = await post({ innings: w.innings, over, bucket });
        if (over === w.over) {
          expect(res.status).toBe(201);
          expect(res.body.prediction).toEqual({ id: expect.any(String), innings: w.innings, over, bucket, points: null });
          expect(rows).toHaveLength(1);
          expect(rows[0].cycle).toBe(p.cycle + w.cycleStep);
        } else {
          expect(res.status).toBe(409);
          expect(res.body.error.code).toBe('LOCKED');
          expect(rows).toHaveLength(0);
        }
        const other = await post({ innings: w.innings === 1 ? 2 : 1, over: w.over, bucket });
        expect(other.status).toBe(409);
        expect(other.body.error.code).toBe('LOCKED');
      }),
      { numRuns: 60 },
    );
  }, PROPERTY_TIMEOUT_MS);

  it('a second prediction, sequential or concurrent, is 409 DUPLICATE and the first is kept', async () => {
    await fc.assert(
      fc.asyncProperty(playedArb, bucketArb, bucketArb, async (p, b1, b2) => {
        const played = play(p.innings, p.outcomes);
        const w = expectedWindow(played);
        const { post, rows } = setup({ state: played.state, cycle: p.cycle });
        const [r1, r2, r3] = await Promise.all([
          post({ innings: w.innings, over: w.over, bucket: b1 }),
          post({ innings: w.innings, over: w.over, bucket: b2 }),
          post({ innings: w.innings, over: w.over, bucket: b1 }),
        ]);
        const statuses = [r1.status, r2.status, r3.status].sort();
        expect(statuses).toEqual([201, 409, 409]);
        for (const r of [r1, r2, r3]) if (r.status === 409) expect(r.body.error.code).toBe('DUPLICATE');
        expect(rows).toHaveLength(1);
      }),
      { numRuns: 40 },
    );
  }, PROPERTY_TIMEOUT_MS);

  it('rejects a bad bucket with 400 and a Guest with 401, storing nothing', async () => {
    await fc.assert(
      fc.asyncProperty(playedArb, fc.string().filter((b) => !BUCKETS.includes(b)), async (p, bad) => {
        const played = play(p.innings, p.outcomes);
        const w = expectedWindow(played);
        const { post, rows } = setup({ state: played.state, cycle: p.cycle });
        expect((await post({ innings: w.innings, over: w.over, bucket: bad })).status).toBe(400);
        expect((await post({ innings: w.innings, over: w.over, bucket: '0-5' }, null)).status).toBe(401);
        expect(rows).toHaveLength(0);
      }),
      { numRuns: 30 },
    );
  }, PROPERTY_TIMEOUT_MS);
});
