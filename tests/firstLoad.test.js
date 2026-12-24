// First page load must not replay the whole stored history (step 1 fix).
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/src/app.js';
import { matchesRouter } from '../server/src/routes/matches.js';
import { createBallStore } from '../server/src/models/Ball.js';
import { createMatchStore } from '../web/src/store/matchStore.js';
import { currentCycleBalls, startSeqFor } from '../web/src/screens/matchCentreHelpers.js';

/** Minimal in-memory stand-in for the Mongoose Ball model. */
function fakeModel(rows) {
  const query = (list) => {
    let out = [...list];
    const q = {
      sort(spec) {
        const [[k, dir]] = Object.entries(spec);
        out.sort((a, b) => (a[k] - b[k]) * dir);
        return q;
      },
      limit(n) {
        out = out.slice(0, n);
        return q;
      },
      lean: async () => out,
    };
    return q;
  };
  const match = (f) => (r) => Object.entries(f).every(([k, v]) => r[k] === v);
  return {
    find: (f) => query(rows.filter(match(f))),
    findOne: (f) => {
      const q = query(rows.filter(match(f)));
      return { sort: (s) => ({ lean: async () => (await q.sort(s).lean())[0] ?? null }) };
    },
  };
}

describe('first load starts at the current cycle', () => {
  it('Ball store finds the first seq of a cycle, or null', async () => {
    const rows = [1, 2, 3, 4, 5].map((seq) => ({ matchId: 'demo', seq, cycle: seq <= 3 ? 1 : 2 }));
    const store = createBallStore(fakeModel(rows));
    expect(await store.firstSeqOfCycle('demo', 2)).toBe(4);
    expect(await store.firstSeqOfCycle('demo', 9)).toBeNull();
  });

  it('GET /matches/:id includes lastSeq, cycle and cycleStartSeq from the feed', async () => {
    const match = { id: 'demo' };
    const app = createApp({
      webDist: '.',
      apiRouters: [
        matchesRouter({
          matches: { list: () => [match], findById: (id) => (id === 'demo' ? match : null) },
          players: { listForMatch: () => [] },
          simulator: { peek: () => null },
          feed: { info: async () => ({ lastSeq: 900, cycle: 4, cycleStartSeq: 801 }) },
        }),
      ],
    });
    const res = await request(app).get('/api/matches/demo');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lastSeq: 900, cycle: 4, cycleStartSeq: 801 });
  });

  it('startSeqFor is the ball before the cycle, else lastSeq, else 0', () => {
    expect(startSeqFor({ lastSeq: 900, cycleStartSeq: 801 })).toBe(800);
    expect(startSeqFor({ lastSeq: 900, cycleStartSeq: 901 })).toBe(900); // cycle has no balls yet
    expect(startSeqFor({ lastSeq: 900 })).toBe(900);
    expect(startSeqFor({})).toBe(0);
  });

  it('a store started at seq N appends N+1 and treats N+2 as a gap, never asking for seq 1', () => {
    const store = createMatchStore({ startSeq: 800 });
    expect(store.lastSeq).toBe(800);
    expect(store.ingest({ seq: 800 })).toBe('discarded');
    expect(store.ingest({ seq: 801 })).toBe('appended');
    expect(store.ingest({ seq: 803 })).toBe('gap');
    expect(store.missing()).toEqual([802]);
  });

  it('merge of the preloaded cycle applies from startSeq + 1', () => {
    const store = createMatchStore({ startSeq: 800 });
    const added = store.merge([801, 802, 803].map((seq) => ({ seq })));
    expect(added).toBe(3);
    expect(store.lastSeq).toBe(803);
  });

  it('currentCycleBalls keeps only the newest cycle', () => {
    const balls = [
      { seq: 1, cycle: 3 },
      { seq: 2, cycle: 3 },
      { seq: 3, cycle: 4 },
    ];
    expect(currentCycleBalls(balls).map((b) => b.seq)).toEqual([3]);
    expect(currentCycleBalls([])).toEqual([]);
  });
});
