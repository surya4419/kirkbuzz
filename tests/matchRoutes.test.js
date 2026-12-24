import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/src/app.js';
import { matchesRouter } from '../server/src/routes/matches.js';
import { ballsRouter } from '../server/src/routes/balls.js';

const match = { _id: 'm1', teamA: 'A', teamB: 'B', status: 'live', currentCycle: 2, createdAt: new Date() };
const matches = {
  list: () => [match],
  findById: (id) => (id === 'm1' ? match : null),
};
const innings = [{ innings: 1, battingTeam: 'A', runs: 5 }];
const snapshot = async () => ({
  innings,
  predictionWindow: { innings: 1, over: 2, open: true },
  lastSeq: 5,
  cycle: 2,
  cycleStartSeq: 1,
  result: null,
});
const ball = (seq) => ({ seq, matchId: 'm1', cycle: 1, innings: 1, over: 1, ball: seq, delivery: seq, legal: true,
  batterId: 'f1', batter: 'R. Varma', nonStriker: 'S. Iyer', bowler: 'K. Das', runs: 1, extras: 0, extraType: null,
  totalRuns: 1, wicket: false, dismissal: null, score: { runs: seq, wickets: 0, overs: `0.${seq}`, runRate: 6, target: null },
  commentary: 'x', commentarySource: 'ai', commentaryOrigin: 'library', timestamp: '2026-12-22T08:30:00.000Z', _id: 'secret' });
const all = [3, 1, 2, 5].map(ball);
const balls = { listSince: (id, since) => all.filter((b) => b.seq > since) };
const app = createApp({
  webDist: '.',
  apiRouters: [matchesRouter({ matches, snapshot }), ballsRouter({ matches, balls })],
});

describe('match routes', () => {
  it('lists matches as { id, teamA, teamB, status } only', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ matches: [{ id: 'm1', teamA: 'A', teamB: 'B', status: 'live' }] });
  });

  it('returns { match, innings, predictionWindow, lastSeq } (plus cycle info); 404 for unknown', async () => {
    const res = await request(app).get('/api/matches/m1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      match: { id: 'm1', teamA: 'A', teamB: 'B', status: 'live' },
      innings,
      predictionWindow: { innings: 1, over: 2, open: true },
      lastSeq: 5,
      cycle: 2,
      cycleStartSeq: 1,
      result: null,
    });
    const nf = await request(app).get('/api/matches/zzz');
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe('NOT_FOUND');
  });

  it('returns balls ascending after since, empty when none', async () => {
    let res = await request(app).get('/api/matches/m1/balls');
    expect(res.body.balls.map((b) => b.seq)).toEqual([1, 2, 3, 5]);
    res = await request(app).get('/api/matches/m1/balls?since=2');
    expect(res.body.balls.map((b) => b.seq)).toEqual([3, 5]);
    res = await request(app).get('/api/matches/m1/balls?since=2147483647');
    expect(res.body.balls).toEqual([]);
  });

  it('returns the same objects as the ws ball message: type ball, names, no internal fields', async () => {
    const res = await request(app).get('/api/matches/m1/balls?since=0');
    const b = res.body.balls[0];
    expect(b).toMatchObject({ type: 'ball', seq: 1, batter: 'R. Varma', bowler: 'K. Das', commentarySource: 'ai' });
    for (const k of ['_id', 'batterId', 'commentaryOrigin', 'createdAt']) expect(b).not.toHaveProperty(k);
  });

  it.each(['-1', 'abc', '1.5', '2147483648', '', '1e3'])('rejects since=%s with 400', async (v) => {
    const res = await request(app).get(`/api/matches/m1/balls?since=${v}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('404 for unknown match balls', async () => {
    const res = await request(app).get('/api/matches/zzz/balls?since=0');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
