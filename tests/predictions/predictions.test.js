// Acceptance tests P1-P8 (Requirements 9.1-9.9, 10.1-10.6, 19.3).
// The spec has no separate test sheet for P1-P8, so the cases are mapped as:
//   P1 bucket validation          P2 window open and lock on first delivery
//   P3 LOCKED current/past/future P4 DUPLICATE
//   P5 Guest 401                  P6 scoring 10/3/0 and repeated settlement
//   P7 prediction_window + leaderboard scopes (all, match, 404, empty)
//   P8 tie order and the coalesced leaderboard broadcast
import { describe, it, expect, afterEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { predictionsRouter } from '../../server/src/routes/predictions.js';
import { leaderboardRouter } from '../../server/src/routes/leaderboard.js';
import { createPredictionService } from '../../server/src/services/predictions.js';
import { createLeaderboardService } from '../../server/src/services/leaderboard.js';
import { createMatchQueue } from '../../server/src/sim/matchQueue.js';

const SECRET = 'test-secret-p1-p8';
const MATCH = 'demo';
const tokenFor = (id) => jwt.sign({ sub: id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

/** Engine state with `completed` finished overs and optionally the first ball of the next over bowled. */
const liveState = (completed, started, innings = 1) => ({
  status: 'live',
  innings,
  legalBalls: completed * 6,
  overBalls: started ? [{}] : [],
});

function setup(initialState) {
  const entry = { state: initialState, cycle: 1 };
  const users = new Map([
    ['fan1', { id: 'fan1', role: 'fan' }],
    ['fan2', { id: 'fan2', role: 'fan' }],
    ['admin1', { id: 'admin1', role: 'admin' }],
  ]);
  const rows = [];
  const totals = new Map();
  const balls = [];
  const matches = (r, f) => Object.keys(f).every((k) => r[k] === f[k]);
  const predictions = {
    create: async (d) => {
      rows.push({ _id: `p${rows.length}`, scored: false, points: 0, ...d });
    },
    findOne: async (f) => rows.find((r) => matches(r, f)) ?? null,
    find: async (f) => rows.filter((r) => matches(r, f)),
    markScored: async (id, points) => {
      const r = rows.find((x) => x._id === id && !x.scored);
      if (!r) return 0;
      r.scored = true;
      r.points = points;
      return 1;
    },
  };
  const broadcasts = [];
  const service = createPredictionService({
    queue: createMatchQueue(),
    loadEntry: async () => entry,
    store: { lastBalls: async () => balls },
    predictions,
    users: { addPoints: async (id, p) => totals.set(id, (totals.get(id) ?? 0) + p) },
    broadcastMessage: (_id, m) => broadcasts.push(m),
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
  return { entry, post, rows, totals, balls, broadcasts, service };
}

describe('P1 bucket validation', () => {
  it('P1 accepts each valid bucket with 201', async () => {
    for (const bucket of ['0-5', '6-10', '11+']) {
      const { post, rows } = setup(liveState(2, false));
      const res = await post({ innings: 1, over: 2, bucket });
      expect(res.status).toBe(201);
      expect(res.body.prediction).toEqual({ over: 2, bucket });
      expect(rows).toHaveLength(1);
    }
  });

  it('P1 rejects an invalid or missing bucket with 400 and stores nothing', async () => {
    const { post, rows } = setup(liveState(2, false));
    for (const bucket of ['12-20', '', '0-6', 5, null, undefined]) {
      const res = await post({ innings: 1, over: 2, bucket });
      expect(res.status).toBe(400);
    }
    expect(rows).toHaveLength(0);
  });
});

describe('P2 window opens and locks on the first delivery', () => {
  it('P2 over stays open until its first delivery, then the window moves to the next over', async () => {
    const ctx = setup(liveState(3, false));
    expect(ctx.service.windowOf(ctx.entry.state, 1)).toEqual({ cycle: 1, innings: 1, over: 3 });
    expect((await ctx.post({ innings: 1, over: 3, bucket: '0-5' })).status).toBe(201);

    ctx.entry.state = liveState(3, true);
    await ctx.service.hooks.afterBall({
      matchId: MATCH,
      record: { legal: true, ball: 1, innings: 1, over: 3 },
      state: ctx.entry.state,
      cycle: 1,
    });
    expect(ctx.service.windowOf(ctx.entry.state, 1).over).toBe(4);
    const locked = await ctx.post({ innings: 1, over: 3, bucket: '6-10' }, tokenFor('fan2'));
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('LOCKED');
    expect((await ctx.post({ innings: 1, over: 4, bucket: '6-10' }, tokenFor('fan2'))).status).toBe(201);
  });

  it('P2 an over is predictable before the match has any delivery (over 0)', async () => {
    const { post } = setup(liveState(0, false));
    expect((await post({ innings: 1, over: 0, bucket: '11+' })).status).toBe(201);
  });
});

describe('P3 LOCKED for current, past and far-future overs', () => {
  it.each([
    ['current (in progress)', 3],
    ['past', 1],
    ['far future', 15],
  ])('P3 %s over is 409 LOCKED', async (_name, over) => {
    // Over 3 is in progress; the open over is 4.
    const { post, rows } = setup(liveState(3, true));
    const res = await post({ innings: 1, over, bucket: '0-5' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LOCKED');
    expect(rows).toHaveLength(0);
  });

  it('P3 the wrong innings is LOCKED', async () => {
    const { post } = setup(liveState(3, false, 1));
    const res = await post({ innings: 2, over: 3, bucket: '0-5' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LOCKED');
  });
});

describe('P4 DUPLICATE', () => {
  it('P4 a second prediction for the same over is 409 DUPLICATE and the first is kept', async () => {
    const { post, rows } = setup(liveState(2, false));
    expect((await post({ innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
    const res = await post({ innings: 1, over: 2, bucket: '11+' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE');
    expect(rows).toHaveLength(1);
    expect(rows[0].bucket).toBe('0-5');
  });

  it('P4 a different user may predict the same over', async () => {
    const { post, rows } = setup(liveState(2, false));
    await post({ innings: 1, over: 2, bucket: '0-5' });
    expect((await post({ innings: 1, over: 2, bucket: '0-5' }, tokenFor('fan2'))).status).toBe(201);
    expect(rows).toHaveLength(2);
  });
});

describe('P5 Admin is fan-only 403', () => {
  it('P5 an Admin token is 403 FORBIDDEN and stores nothing', async () => {
    const { post, rows } = setup(liveState(2, false));
    const res = await post({ innings: 1, over: 2, bucket: '0-5' }, tokenFor('admin1'));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(rows).toHaveLength(0);
  });
});

describe('P5 Guest 401', () => {
  it('P5 a request without a token is 401 and stores nothing', async () => {
    const { post, rows } = setup(liveState(2, false));
    const res = await post({ innings: 1, over: 2, bucket: '0-5' }, null);
    expect(res.status).toBe(401);
    expect(rows).toHaveLength(0);
  });

  it('P5 an invalid token is 401', async () => {
    const { post } = setup(liveState(2, false));
    expect((await post({ innings: 1, over: 2, bucket: '0-5' }, 'garbage')).status).toBe(401);
  });
});

describe('P6 scoring and repeated settlement', () => {
  /** Over 2 delivers `runs` runs; fans predict one bucket each. */
  async function settleWith(runs, bucket) {
    const ctx = setup(liveState(2, false));
    await ctx.post({ innings: 1, over: 2, bucket });
    ctx.balls.push({ innings: 1, over: 2, cycle: 1, runs, extras: 0 });
    return ctx;
  }

  it.each([
    ['exact bucket', 8, '6-10', 10],
    ['adjacent bucket', 8, '0-5', 3],
    ['adjacent bucket (high)', 8, '11+', 3],
    ['two buckets away', 12, '0-5', 0],
  ])('P6 %s scores %i points', async (_n, runs, bucket, expected) => {
    const ctx = await settleWith(runs, bucket);
    expect(await ctx.service.settleOver(MATCH, 1, 2, 1)).toBe(1);
    expect(ctx.rows[0]).toMatchObject({ scored: true, points: expected });
    expect(ctx.totals.get('fan1') ?? 0).toBe(expected);
  });

  it('P6 wides and no-balls count toward the over total', async () => {
    const ctx = await settleWith(0, '6-10');
    ctx.balls.length = 0;
    ctx.balls.push({ innings: 1, over: 2, cycle: 1, runs: 0, extras: 7 }, { innings: 1, over: 2, cycle: 1, runs: 1, extras: 0 });
    await ctx.service.settleOver(MATCH, 1, 2, 1);
    expect(ctx.rows[0].points).toBe(10);
  });

  it('P6 repeated settlement awards points once', async () => {
    const ctx = await settleWith(8, '6-10');
    expect(await ctx.service.settleOver(MATCH, 1, 2, 1)).toBe(1);
    expect(await ctx.service.settleOver(MATCH, 1, 2, 1)).toBe(0);
    expect(await ctx.service.settleOver(MATCH, 1, 2, 1)).toBe(0);
    expect(ctx.totals.get('fan1')).toBe(10);
  });

  it('P6 the sixth legal ball settles the over through the simulator hook', async () => {
    const ctx = await settleWith(8, '6-10');
    ctx.entry.state = liveState(3, false);
    await ctx.service.hooks.afterBall({
      matchId: MATCH,
      record: { legal: true, ball: 6, innings: 1, over: 2 },
      state: ctx.entry.state,
      cycle: 1,
    });
    expect(ctx.totals.get('fan1')).toBe(10);
  });
});

describe('P7 prediction_window broadcast and leaderboard scopes', () => {
  it('P7 prediction_window is broadcast once when the first delivery moves the window', async () => {
    const ctx = setup(liveState(1, false));
    ctx.entry.state = liveState(1, true);
    const input = { matchId: MATCH, record: { legal: true, ball: 1, innings: 1, over: 1 }, state: ctx.entry.state, cycle: 1 };
    await ctx.service.hooks.afterBall(input);
    await ctx.service.hooks.afterBall({ ...input, record: { legal: true, ball: 2, innings: 1, over: 1 } });
    const windows = ctx.broadcasts.filter((m) => m.type === 'prediction_window');
    expect(windows).toEqual([{ type: 'prediction_window', matchId: MATCH, cycle: 1, innings: 1, over: 2 }]);
  });

  function lbApp({ all, match }) {
    const service = createLeaderboardService({
      source: {
        allTime: async () => all,
        matchTotals: async () => match,
        isKnownMatch: (id) => id === MATCH,
      },
    });
    return request(createApp({ webDist: '.', apiRouters: [leaderboardRouter({ leaderboard: service })] }));
  }

  const allRows = [
    { userId: 'u1', displayName: 'Asha', points: 30, createdAt: 1 },
    { userId: 'u2', displayName: 'Ben', points: 50, createdAt: 2 },
  ];
  const matchRows = [{ userId: 'u1', displayName: 'Asha', points: 13, createdAt: 1 }];

  it('P7 all-time scope returns ranked entries with public fields only', async () => {
    const res = await lbApp({ all: allRows, match: matchRows }).get('/api/leaderboard');
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([
      { rank: 1, userId: 'u2', displayName: 'Ben', points: 50 },
      { rank: 2, userId: 'u1', displayName: 'Asha', points: 30 },
    ]);
  });

  it('P7 match scope returns that match totals', async () => {
    const res = await lbApp({ all: allRows, match: matchRows }).get(`/api/leaderboard?scope=match&matchId=${MATCH}`);
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([{ rank: 1, userId: 'u1', displayName: 'Asha', points: 13 }]);
  });

  it('P7 an unknown match is 404', async () => {
    const res = await lbApp({ all: allRows, match: matchRows }).get('/api/leaderboard?scope=match&matchId=nope');
    expect(res.status).toBe(404);
  });

  it('P7 an empty leaderboard is an empty list', async () => {
    const app = lbApp({ all: [], match: [] });
    const a = await app.get('/api/leaderboard');
    expect(a.status).toBe(200);
    expect(a.body.entries).toEqual([]);
    const m = await app.get(`/api/leaderboard?scope=match&matchId=${MATCH}`);
    expect(m.body.entries).toEqual([]);
  });
});

describe('P8 tie order and coalesced leaderboard broadcast', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('P8 ties share the lowest rank and order by earliest signup then userId', async () => {
    const all = [
      { userId: 'u3', displayName: 'C', points: 10, createdAt: 5 },
      { userId: 'u2', displayName: 'B', points: 10, createdAt: 1 },
      { userId: 'u1', displayName: 'A', points: 10, createdAt: 1 },
      { userId: 'u4', displayName: 'D', points: 3, createdAt: 0 },
    ];
    const service = createLeaderboardService({
      source: { allTime: async () => all, matchTotals: async () => [], isKnownMatch: () => true },
    });
    const res = await request(createApp({ webDist: '.', apiRouters: [leaderboardRouter({ leaderboard: service })] })).get(
      '/api/leaderboard',
    );
    expect(res.body.entries.map((e) => [e.userId, e.rank])).toEqual([
      ['u1', 1],
      ['u2', 1],
      ['u3', 1],
      ['u4', 4],
    ]);
  });

  it('P8 a burst of changes broadcasts at most one leaderboard message per second', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const sent = [];
    const service = createLeaderboardService({
      source: {
        allTime: async () => [{ userId: 'u1', displayName: 'A', points: 10, createdAt: 1 }],
        matchTotals: async () => [{ userId: 'u1', displayName: 'A', points: 10, createdAt: 1 }],
        isKnownMatch: () => true,
      },
      broadcastMessage: (matchId, m) => sent.push({ at: Date.now(), matchId, m }),
    });

    for (let i = 0; i < 10; i++) service.notifyPointsChanged(MATCH);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].m).toMatchObject({ type: 'leaderboard', matchId: MATCH });
    expect(sent[0].m.entries).toHaveLength(1);

    // Changes during the quiet second collapse into one trailing broadcast within 2 s.
    for (let i = 0; i < 10; i++) service.notifyPointsChanged(MATCH);
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    expect(sent[1].at - sent[0].at).toBeGreaterThanOrEqual(1000);
    expect(sent[1].at - sent[0].at).toBeLessThanOrEqual(2000);

    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(2);
    service.stop();
  });
});
