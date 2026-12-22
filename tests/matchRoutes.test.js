import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/src/app.js';
import { matchesRouter } from '../server/src/routes/matches.js';
import { ballsRouter } from '../server/src/routes/balls.js';

const match = { id: 'm1', teams: ['A', 'B'] };
const matches = {
  list: () => [match],
  findById: (id) => (id === 'm1' ? match : null),
};
const players = { listForMatch: () => ({ A: [{ id: 'p1' }], B: [{ id: 'p2' }] }) };
const simulator = { peek: (id) => (id === 'm1' ? { runs: 5 } : null) };
const all = [3, 1, 2, 5].map((seq) => ({ seq }));
const balls = { listSince: (id, since) => all.filter((b) => b.seq > since) };

const app = createApp({
  webDist: '.',
  apiRouters: [matchesRouter({ matches, players, simulator }), ballsRouter({ matches, balls })],
});

describe('match routes', () => {
  it('lists matches', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(res.body.matches).toEqual([match]);
  });

  it('returns match, state and squads; 404 for unknown', async () => {
    const res = await request(app).get('/api/matches/m1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ match, state: { runs: 5 }, squads: await players.listForMatch() });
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
