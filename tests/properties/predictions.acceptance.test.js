// Feature: krikbuzz-live, Property 20: Prediction acceptance and locking
// **Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.5**
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { predictionsRouter } from '../../server/src/routes/predictions.js';
import { createPredictionService } from '../../server/src/services/predictions.js';
import { createMatchQueue } from '../../server/src/sim/matchQueue.js';
import { BUCKETS } from '../../server/src/services/scoring.js';

const SECRET = 'test-secret-predictions';
const MATCH = 'demo';
const tokenFor = (id) => jwt.sign({ sub: id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

/** Engine state: `over` completed overs, optionally with the first delivery of the next over bowled. */
const liveState = (innings, completedOvers, started) => ({
  status: 'live',
  innings,
  legalBalls: completedOvers * 6,
  overBalls: started ? [{}] : [],
});

function setup(entry) {
  const users = new Map([
    ['fan1', { id: 'fan1', role: 'fan' }],
    ['admin1', { id: 'admin1', role: 'admin' }],
  ]);
  const rows = [];
  const predictions = {
    create: async (d) => {
      rows.push({ ...d });
    },
    findOne: async (f) =>
      rows.find((r) => Object.keys(f).every((k) => r[k] === f[k])) ?? null,
    find: async () => [],
    markScored: async () => 0,
  };
  const announced = [];
  const service = createPredictionService({
    queue: createMatchQueue(),
    loadEntry: async () => entry,
    store: { lastBalls: async () => [] },
    predictions,
    users: { addPoints: async () => {} },
    broadcastMessage: (_id, m) => announced.push(m),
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
  return { app, post, rows, announced, service };
}

const stateArb = fc.record({
  innings: fc.integer({ min: 1, max: 2 }),
  completed: fc.integer({ min: 0, max: 18 }),
  started: fc.boolean(),
  cycle: fc.integer({ min: 1, max: 3 }),
});
const bucketArb = fc.constantFrom(...BUCKETS);

// Each run does several supertest requests (each binds an ephemeral port). Under full-suite load the
// default 5 s limit is too tight, so give every property an explicit limit. Runs and assertions are unchanged.
const PROPERTY_TIMEOUT_MS = 60_000;

describe('Property 20: Prediction acceptance and locking', () => {
  it('accepts only the open over; started, past and far-future overs are 409 LOCKED', async () => {
    await fc.assert(
      fc.asyncProperty(stateArb, bucketArb, fc.integer({ min: 0, max: 19 }), async (s, bucket, over) => {
        const entry = { state: liveState(s.innings, s.completed, s.started), cycle: s.cycle };
        const open = s.completed + (s.started ? 1 : 0);
        const { post, rows } = setup(entry);
        const res = await post({ innings: s.innings, over, bucket });
        if (over === open) {
          expect(res.status).toBe(201);
          expect(res.body.prediction).toEqual({ over, bucket });
          expect(rows).toHaveLength(1);
          expect(rows[0].cycle).toBe(s.cycle);
        } else {
          expect(res.status).toBe(409);
          expect(res.body.error.code).toBe('LOCKED');
          expect(rows).toHaveLength(0);
        }
        // wrong innings is always locked
        const other = await post({ innings: s.innings === 1 ? 2 : 1, over: open, bucket });
        expect(other.status).toBe(409);
        expect(other.body.error.code).toBe('LOCKED');
      }),
      { numRuns: 40 },
    );
  }, PROPERTY_TIMEOUT_MS);

  it('second prediction for the same over is 409 DUPLICATE and keeps the first', async () => {
    await fc.assert(
      fc.asyncProperty(stateArb, bucketArb, bucketArb, async (s, b1, b2) => {
        const entry = { state: liveState(s.innings, s.completed, s.started), cycle: s.cycle };
        const open = s.completed + (s.started ? 1 : 0);
        const { post, rows } = setup(entry);
        expect((await post({ innings: s.innings, over: open, bucket: b1 })).status).toBe(201);
        const res = await post({ innings: s.innings, over: open, bucket: b2 });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('DUPLICATE');
        expect(rows).toHaveLength(1);
        expect(rows[0].bucket).toBe(b1);
      }),
      { numRuns: 40 },
    );
  }, PROPERTY_TIMEOUT_MS);

  it('rejects a bad bucket with 400 and a Guest with 401', async () => {
    await fc.assert(
      fc.asyncProperty(
        stateArb,
        fc.string().filter((b) => !BUCKETS.includes(b)),
        async (s, bad) => {
          const entry = { state: liveState(s.innings, s.completed, s.started), cycle: s.cycle };
          const open = s.completed + (s.started ? 1 : 0);
          const { post, rows } = setup(entry);
          const r400 = await post({ innings: s.innings, over: open, bucket: bad });
          expect(r400.status).toBe(400);
          const r401 = await post({ innings: s.innings, over: open, bucket: '0-5' }, null);
          expect(r401.status).toBe(401);
          expect(rows).toHaveLength(0);
        },
      ),
      { numRuns: 30 },
    );
  }, PROPERTY_TIMEOUT_MS);

  it('window locks on the first delivery of an over and moves to the next over', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 2 }),
        fc.integer({ min: 0, max: 18 }),
        bucketArb,
        async (innings, k, bucket) => {
          const entry = { state: liveState(innings, k, false), cycle: 1 };
          const { post, rows, announced, service } = setup(entry);
          // Before the first delivery of over k, over k is open.
          expect(service.windowOf(entry.state, 1).over).toBe(k);
          // First delivery of over k is processed.
          entry.state = liveState(innings, k, true);
          await service.hooks.afterBall({
            matchId: MATCH,
            record: { legal: true, ball: 1, innings, over: k },
            state: entry.state,
            cycle: 1,
          });
          expect(announced.at(-1)).toMatchObject({ type: 'prediction_window', innings, over: k + 1 });
          const locked = await post({ innings, over: k, bucket });
          expect(locked.status).toBe(409);
          expect(locked.body.error.code).toBe('LOCKED');
          const next = await post({ innings, over: k + 1, bucket });
          expect(next.status).toBe(201);
          expect(rows).toHaveLength(1);
        },
      ),
      { numRuns: 40 },
    );
  }, PROPERTY_TIMEOUT_MS);
});
