// Predictions P1-P8 (spec section 15) plus the section 9 window rules.
// The real simulator, engine and prediction hooks run together on scripted deliveries,
// so locking and scoring are tested on the same path the live match uses.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { predictionsRouter } from '../../server/src/routes/predictions.js';
import { leaderboardRouter } from '../../server/src/routes/leaderboard.js';
import { createPredictionService } from '../../server/src/services/predictions.js';
import { createLeaderboardService, rank } from '../../server/src/services/leaderboard.js';
import { createSimulator } from '../../server/src/sim/simulator.js';
import { createMatchQueue } from '../../server/src/sim/matchQueue.js';
import { bucketOf, scoreOver } from '../../server/src/services/scoring.js';
import { fakePredictions } from '../helpers/fakePredictions.js';

const SECRET = 'test-secret-p1-p8';
const MATCH = 'demo';
const tokenFor = (id) => jwt.sign({ sub: id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

// rng values that make sampleOutcome pick a given delivery (see sim/sampler.js bands).
const RNG = { dot: [0.1], single: [0.5], two: [0.7], four: [0.8], six: [0.9], wide: [0.98, 0.1] };

function rig() {
  const users = new Map([
    ['fan1', { id: 'fan1', role: 'fan', name: 'Asha', createdAt: new Date(1) }],
    ['fan2', { id: 'fan2', role: 'fan', name: 'Ravi', createdAt: new Date(2) }],
    ['admin1', { id: 'admin1', role: 'admin', name: 'Boss', createdAt: new Date(3) }],
  ]);
  const balls = [];
  const store = {
    insertBall: async (b) => void balls.push(b),
    maxSeq: async () => balls.reduce((m, b) => Math.max(m, b.seq), 0),
    lastBalls: async (_id, n) => balls.slice(-n),
  };
  const script = [];
  const rng = () => (script.length ? script.shift() : 0.5);
  const queue = createMatchQueue();
  const predictions = fakePredictions();
  const broadcasts = [];
  let simulator;
  const service = createPredictionService({
    queue,
    loadEntry: (id) => simulator.loadEntry(id),
    store,
    predictions,
    broadcastMessage: (_id, m) => broadcasts.push(m),
  });
  simulator = createSimulator({
    store,
    rng,
    queue,
    hooks: service.hooks,
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
    onError: (e) => {
      throw e;
    },
  });
  const leaderboard = createLeaderboardService({
    source: {
      isKnownMatch: (id) => id === MATCH,
      currentCycle: () => simulator.peek(MATCH)?.cycle ?? null,
      totals: async (matchId, cycle) => {
        const sums = new Map();
        for (const r of predictions.rows) {
          if (r.matchId !== matchId || r.points == null || (cycle != null && r.cycle !== cycle)) continue;
          sums.set(r.userId, (sums.get(r.userId) ?? 0) + r.points);
        }
        return [...sums].map(([userId, points]) => ({ userId, points, name: users.get(userId)?.name, createdAt: users.get(userId)?.createdAt }));
      },
    },
  });
  const app = createApp({
    webDist: '.',
    apiRouters: [
      predictionsRouter({ predictions: service, users: { findById: async (id) => users.get(id) ?? null }, secret: SECRET, isKnownMatch: (id) => id === MATCH }),
      leaderboardRouter({ leaderboard }),
    ],
  });
  const post = (body, user = 'fan1') => {
    const r = request(app).post(`/api/matches/${MATCH}/predictions`);
    return (user ? r.set('Authorization', `Bearer ${tokenFor(user)}`) : r).send(body);
  };
  /** Bowl scripted deliveries: 'single', 'four', 'wide', 'wicket', ... */
  async function bowl(...kinds) {
    for (const k of kinds) {
      if (k === 'wicket') await simulator.simulate(MATCH, 'wicket');
      else {
        script.push(...RNG[k]);
        await simulator.simulate(MATCH, 'step');
      }
    }
  }
  const window = () => service.currentWindow(MATCH);
  return { app, post, bowl, window, balls, predictions, broadcasts, service, simulator };
}

const six = (k) => Array(6).fill(k);

describe('P1 predict the next over', () => {
  it('P1 over 1 is open before the first ball and returns 201 { prediction } with points null', async () => {
    const r = rig();
    expect(await r.window()).toEqual({ innings: 1, over: 1, open: true });
    const res = await r.post({ innings: 1, over: 1, bucket: '6-10' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ prediction: { id: expect.any(String), innings: 1, over: 1, bucket: '6-10', points: null } });
  });
  it('P1 while over N-1 is bowled, over N is open; an admin may predict too', async () => {
    const r = rig();
    await r.bowl('single');
    expect(await r.window()).toEqual({ innings: 1, over: 2, open: true });
    expect((await r.post({ innings: 1, over: 2, bucket: '0-5' }, 'admin1')).status).toBe(201);
  });
});

describe('P2 one prediction per fan per over', () => {
  it('P2 the same over again is 409 DUPLICATE; two requests at once give one 201', async () => {
    const r = rig();
    expect((await r.post({ innings: 1, over: 1, bucket: '0-5' })).status).toBe(201);
    const again = await r.post({ innings: 1, over: 1, bucket: '11+' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('DUPLICATE');
    const both = await Promise.all([r.post({ innings: 1, over: 1, bucket: '0-5' }, 'fan2'), r.post({ innings: 1, over: 1, bucket: '6-10' }, 'fan2')]);
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(r.predictions.rows).toHaveLength(2);
  });
});

describe('P3 lock', () => {
  it('P3 the first delivery of an over locks it, a wide included', async () => {
    const r = rig();
    await r.bowl(...six('single')); // over 1 done, over 2 not started: over 2 still open
    expect(await r.window()).toEqual({ innings: 1, over: 2, open: true });
    await r.bowl('wide'); // first delivery of over 2 (illegal) locks it
    const locked = await r.post({ innings: 1, over: 2, bucket: '0-5' });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('LOCKED');
    expect(await r.window()).toEqual({ innings: 1, over: 3, open: true });
  });
  it.each([
    ['current', 2],
    ['past', 1],
    ['far future', 9],
  ])('P3 a %s over is 409 LOCKED', async (_n, over) => {
    const r = rig();
    await r.bowl(...six('single'), 'single'); // over 2 in progress, over 3 open
    const res = await r.post({ innings: 1, over, bucket: '0-5' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LOCKED');
  });
  it('P3 the wrong innings is 409 LOCKED; guest is 401', async () => {
    const r = rig();
    expect((await r.post({ innings: 2, over: 1, bucket: '0-5' })).status).toBe(409);
    expect((await r.post({ innings: 1, over: 1, bucket: '0-5' }, null)).status).toBe(401);
  });
});

describe('P4 invalid bucket', () => {
  it.each(['12-20', '', '0-6', 5, null, undefined])('P4 bucket %s is 400 and stores nothing', async (bucket) => {
    const r = rig();
    const res = await r.post({ innings: 1, over: 1, bucket });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(r.predictions.rows).toHaveLength(0);
  });
});

describe('P5 / P6 buckets and points', () => {
  it('P5 actual 5, 6, 10, 11 fall in 0-5, 6-10, 6-10, 11+', () => {
    expect([5, 6, 10, 11].map(bucketOf)).toEqual(['0-5', '6-10', '6-10', '11+']);
    expect(bucketOf(0)).toBe('0-5');
  });
  it('P6 exact 10, neighbour 3, two apart 0 (either neighbour counts)', () => {
    expect(scoreOver('6-10', 8)).toBe(10);
    expect(scoreOver('0-5', 8)).toBe(3);
    expect(scoreOver('11+', 8)).toBe(3);
    expect(scoreOver('0-5', 12)).toBe(0);
    expect(scoreOver('11+', 2)).toBe(0);
  });
  it('P6 the sixth legal ball scores the over using all runs, wides included', async () => {
    const r = rig();
    await r.post({ innings: 1, over: 1, bucket: '6-10' });
    await r.post({ innings: 1, over: 1, bucket: '0-5' }, 'fan2');
    await r.bowl('four', 'wide', 'single', 'single', 'dot', 'dot'); // 4 + 1 + 1 + 1 = 7 so far, 5 legal
    expect(r.predictions.rows.every((p) => p.points === null)).toBe(true);
    await r.bowl('dot'); // sixth legal ball
    const byUser = Object.fromEntries(r.predictions.rows.map((p) => [p.userId, p]));
    expect(byUser.fan1).toMatchObject({ points: 10, actualRuns: 7 });
    expect(byUser.fan2).toMatchObject({ points: 3, actualRuns: 7 });
  });
});

describe('P7 scoring runs once', () => {
  it('P7 settling an over twice changes nothing the second time', async () => {
    const r = rig();
    await r.post({ innings: 1, over: 1, bucket: '0-5' });
    await r.bowl(...six('single'));
    const once = JSON.stringify(r.predictions.rows);
    const overBalls = r.balls.filter((b) => b.over === 1);
    expect(await r.service.settleOver(MATCH, 1, 1, 1, overBalls)).toBe(0);
    expect(JSON.stringify(r.predictions.rows)).toBe(once);
  });
});

describe('innings and cycle boundaries', () => {
  it('innings 2 over 1 opens during the last over of innings 1 and locks on its first ball', async () => {
    const r = rig();
    // Singles, so innings 2 has a real target (121) and its first ball does not win the match.
    for (let o = 0; o < 19; o++) await r.bowl(...six('single'));
    await r.bowl('single'); // over 20 in progress
    expect(await r.window()).toEqual({ innings: 2, over: 1, open: true });
    expect((await r.post({ innings: 2, over: 1, bucket: '0-5' })).status).toBe(201);
    await r.bowl(...Array(5).fill('single')); // innings 1 ends after 120 legal balls
    expect(await r.window()).toEqual({ innings: 2, over: 1, open: true });
    await r.bowl('single'); // first ball of innings 2
    expect((await r.post({ innings: 2, over: 1, bucket: '0-5' }, 'fan2')).status).toBe(409);
    expect(await r.window()).toEqual({ innings: 2, over: 2, open: true });
  });
  it('an innings that ends mid-over scores the runs made; the over opened after it is void', async () => {
    const r = rig();
    await r.bowl(...six('wicket')); // over 1: six wickets
    await r.post({ innings: 1, over: 2, bucket: '0-5' }); // still open before over 2 starts
    await r.bowl('four'); // over 2 starts; over 3 opens
    await r.post({ innings: 1, over: 3, bucket: '0-5' });
    await r.bowl('wicket', 'wicket', 'wicket', 'wicket'); // 10th wicket mid over 2
    const p2 = r.predictions.rows.find((p) => p.over === 2);
    const p3 = r.predictions.rows.find((p) => p.over === 3);
    expect(p2).toMatchObject({ points: 10, actualRuns: 4 });
    expect(p3).toMatchObject({ points: 0, void: true, actualRuns: null });
    expect(await r.window()).toEqual({ innings: 2, over: 1, open: true });
  });
  it('prediction_window is sent on change: the old window closed, the new one open', async () => {
    const r = rig();
    await r.bowl('single'); // over 1 starts: window 1 -> 2
    await r.bowl('single'); // no change
    const windows = r.broadcasts.filter((m) => m.type === 'prediction_window');
    expect(windows).toEqual([
      { type: 'prediction_window', matchId: MATCH, cycle: 1, innings: 1, over: 2, open: true },
    ]);
    await r.bowl(...Array(5).fill('single')); // balls 3-7: ball 7 is the first of over 2 (window 2 -> 3)
    await r.bowl('single'); // ball 8: no change
    const later = r.broadcasts.filter((m) => m.type === 'prediction_window').slice(1);
    expect(later).toEqual([
      { type: 'prediction_window', matchId: MATCH, cycle: 1, innings: 1, over: 2, open: false },
      { type: 'prediction_window', matchId: MATCH, cycle: 1, innings: 1, over: 3, open: true },
    ]);
  });
});

describe('P8 leaderboard', () => {
  it('P8 GET /matches/:id/leaderboard is sorted by points with { rank, userId, name, points }', async () => {
    const r = rig();
    await r.post({ innings: 1, over: 1, bucket: '0-5' }); // fan1
    await r.post({ innings: 1, over: 1, bucket: '11+' }, 'fan2');
    await r.bowl(...six('single')); // 6 runs: fan1 3 points, fan2 3 points
    await r.post({ innings: 1, over: 2, bucket: '6-10' }, 'fan2');
    await r.bowl(...six('single')); // fan2 +10
    const res = await request(r.app).get(`/api/matches/${MATCH}/leaderboard`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      leaderboard: [
        { rank: 1, userId: 'fan2', name: 'Ravi', points: 13 },
        { rank: 2, userId: 'fan1', name: 'Asha', points: 3 },
      ],
    });
    const thisMatch = await request(r.app).get(`/api/matches/${MATCH}/leaderboard?scope=match`);
    expect(thisMatch.body.leaderboard.map((e) => e.points)).toEqual([13, 3]);
    expect((await request(r.app).get(`/api/matches/${MATCH}/leaderboard?scope=bad`)).status).toBe(400);
    expect((await request(r.app).get('/api/matches/nope/leaderboard')).status).toBe(404);
  });
  it('P8 ties share the lowest rank and are ordered by earliest signup, then userId', () => {
    const out = rank([
      { userId: 'b', name: 'B', points: 10, createdAt: new Date(2) },
      { userId: 'a', name: 'A', points: 10, createdAt: new Date(2) },
      { userId: 'c', name: 'C', points: 10, createdAt: new Date(1) },
      { userId: 'd', name: 'D', points: 3, createdAt: new Date(0) },
    ]);
    expect(out).toEqual([
      { rank: 1, userId: 'c', name: 'C', points: 10 },
      { rank: 1, userId: 'a', name: 'A', points: 10 },
      { rank: 1, userId: 'b', name: 'B', points: 10 },
      { rank: 4, userId: 'd', name: 'D', points: 3 },
    ]);
  });
});
