import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createSimulator } from '../../server/src/sim/simulator.js';
import { OUTCOME_WEIGHTS, sampleCategory } from '../../server/src/sim/sampler.js';
import { createFakeClock } from '../../server/src/lib/clock.js';
import { createSeededRng } from '../../server/src/lib/rng.js';
import { INDEX_SPECS, ensureIndexes } from '../../server/src/models/indexes.js';
import { seedIfEmpty } from '../../server/src/models/seed.js';
import { COLLECTION_NAMES } from '../../server/src/models/index.js';
import { createApp } from '../../server/src/app.js';
import { matchesRouter } from '../../server/src/routes/matches.js';
import { ballsRouter } from '../../server/src/routes/balls.js';

// R6: Simulator (Req 3.4, 3.5, 3.7, 3.9). R7: indexes, seed, balls route (Req 4.2-4.4, 4.8, 5.6, 19.2).

function memStore() {
  const balls = [];
  const s = {
    balls,
    unreadable: 0,
    reads: 0,
    async insertBall(b) { balls.push(structuredClone(b)); },
    async maxSeq() {
      s.reads += 1;
      if (s.unreadable > 0) { s.unreadable -= 1; throw new Error('store unreadable'); }
      return balls.reduce((m, b) => Math.max(m, b.seq), 0);
    },
    async lastBalls(_id, n) { return balls.slice(-n); },
  };
  return s;
}

/** Manual timers: a captured setTimeout queue driven by `fire`. */
function manualTimers(clock) {
  const pending = [];
  return {
    pending,
    setTimeout: (fn, ms) => { const h = { fn, ms, live: true }; pending.push(h); return h; },
    clearTimeout: (h) => { if (h) h.live = false; },
    /** Advance the fake clock by the timer's delay and run it to completion. */
    async fire() {
      const h = pending.shift();
      if (!h || !h.live) return null;
      clock.advance(h.ms);
      await h.fn();
      return h.ms;
    },
  };
}

function makeSim(store, { rng = createSeededRng(5), clock = createFakeClock(0), errors = [] } = {}) {
  const timers = manualTimers(clock);
  const sim = createSimulator({
    store, rng, clock, timers, ballIntervalMs: 1000, onError: (e) => errors.push(e),
  });
  return { sim, timers, clock, errors };
}

describe('R6 simulator', () => {
  it('R6 outcome weights total 100 and map one rng draw to the right category', () => {
    const total = OUTCOME_WEIGHTS.reduce((s, w) => s + w.weight, 0);
    expect(total).toBeCloseTo(100, 10);
    expect(Object.fromEntries(OUTCOME_WEIGHTS.map((w) => [w.key, w.weight]))).toEqual({
      dot: 33, single: 34, two: 8, three: 1, four: 11, six: 5, wicket: 4.5, extras: 3.5,
    });
    // Fake rng returning the midpoint of each cumulative band picks that band.
    let acc = 0;
    for (const { key, weight } of OUTCOME_WEIGHTS) {
      const mid = (acc + weight / 2) / 100;
      expect(sampleCategory(() => mid)).toBe(key);
      acc += weight;
    }
    expect(sampleCategory(() => 0.99999)).toBe('extras');
  });

  it('R6 rolls over to a new Cycle in the next tick within 3 s and Seq never resets', async () => {
    const store = memStore();
    const { sim, timers, clock } = makeSim(store);
    await sim.start();
    // 2 innings x 4 overs = at least 48 legal balls; run until cycle 2 appears.
    let guard = 0;
    while (!store.balls.some((b) => b.cycle === 2) && guard++ < 400) await timers.fire();
    const first2 = store.balls.findIndex((b) => b.cycle === 2);
    expect(first2).toBeGreaterThan(0);
    const last1 = store.balls[first2 - 1];
    const next = store.balls[first2];
    expect(last1.cycle).toBe(1);
    expect(next).toMatchObject({ cycle: 2, innings: 1, over: 0, ball: 1, delivery: 1 });
    expect(next.seq).toBe(last1.seq + 1);
    expect(next.timestamp - last1.timestamp).toBeLessThanOrEqual(3000);
    expect(store.balls.map((b) => b.seq)).toEqual(store.balls.map((_, i) => i + 1));
    expect(clock.now()).toBeGreaterThan(0);
  });

  it('R6 resumes from max(seq) + 1 after a restart', async () => {
    const store = memStore();
    const first = makeSim(store).sim;
    for (let i = 0; i < 17; i++) await first.simulate('demo', 'ball');
    first.stop();
    const max = Math.max(...store.balls.map((b) => b.seq));
    expect(max).toBe(17);

    const { sim, timers } = makeSim(store, { rng: createSeededRng(99) });
    await sim.start();
    await timers.fire();
    expect(store.balls).toHaveLength(18);
    expect(store.balls[17].seq).toBe(max + 1);
    expect(store.balls[17].cycle).toBe(store.balls[16].cycle);
  });

  it('R6 resumes at seq 1 when the store holds no balls', async () => {
    const store = memStore();
    const { sim, timers } = makeSim(store);
    await sim.start();
    await timers.fire();
    expect(store.balls.map((b) => b.seq)).toEqual([1]);
  });

  it('R6 retries every 5 s while the store is unreadable, then starts within 5 s', async () => {
    const store = memStore();
    store.unreadable = 2;
    const { sim, timers, errors } = makeSim(store);
    await sim.start();
    expect(errors).toHaveLength(1);
    expect(timers.pending.map((h) => h.ms)).toEqual([5000]);
    expect(store.balls).toHaveLength(0);

    await timers.fire(); // retry 1 still fails
    expect(errors).toHaveLength(2);
    expect(timers.pending.map((h) => h.ms)).toEqual([5000]);

    await timers.fire(); // retry 2 succeeds, first tick scheduled
    expect(errors).toHaveLength(2);
    expect(timers.pending).toHaveLength(1);
    expect(timers.pending[0].ms).toBeLessThanOrEqual(5000);
    await timers.fire();
    expect(store.balls.map((b) => b.seq)).toEqual([1]);
    sim.stop();
  });
});

// ---- R7 ----

function idempotentDb(initial = {}) {
  const data = Object.fromEntries(COLLECTION_NAMES.map((n) => [n, [...(initial[n] ?? [])]]));
  const indexes = new Map();
  return {
    data,
    indexes,
    collection: (name) => ({
      countDocuments: async () => data[name].length,
      insertMany: async (docs) => void data[name].push(...docs),
      insertOne: async (doc) => void data[name].push(doc),
      createIndex: async (keys, opts) => {
        indexes.set(`${name}:${JSON.stringify(keys)}`, opts);
      },
    }),
  };
}

describe('R7 indexes, seed and balls-since route', () => {
  it('R7 creates every index with the TTL and unique options, and is idempotent', async () => {
    const db = idempotentDb();
    await ensureIndexes(db);
    const first = new Map(db.indexes);
    await ensureIndexes(db);
    expect(db.indexes.size).toBe(INDEX_SPECS.length);
    expect([...db.indexes]).toEqual([...first]);
    expect(db.indexes.get('balls:{"createdAt":1}')).toEqual({ expireAfterSeconds: 604800 });
    expect(db.indexes.get('chats:{"createdAt":1}')).toEqual({ expireAfterSeconds: 86400 });
    expect(db.indexes.get('balls:{"matchId":1,"seq":1}')).toEqual({ unique: true });
    expect(db.indexes.get('users:{"email":1}')).toEqual({ unique: true });
  });

  it('R7 drops a stale unique predictions index (no cycle) before creating the new one', async () => {
    const dropped = [];
    const created = [];
    const log = { info: (m) => created.push(`log:${m}`) };
    const db = {
      collection: (name) => ({
        createIndex: async (keys) => void created.push(`${name}:${JSON.stringify(keys)}`),
        indexes: async () =>
          name === 'predictions'
            ? [
                { name: '_id_', key: { _id: 1 } },
                { name: 'old', key: { userId: 1, matchId: 1, innings: 1, over: 1 }, unique: true },
                { name: 'cur', key: { userId: 1, matchId: 1, cycle: 1, innings: 1, over: 1 }, unique: true },
                { name: 'plain', key: { matchId: 1, innings: 1, over: 1, scored: 1 } },
              ]
            : [],
        dropIndex: async (n) => void dropped.push(n),
      }),
    };
    await ensureIndexes(db, log);
    expect(dropped).toEqual(['old']);
    expect(created.some((c) => c.startsWith('log:') && c.includes('stale'))).toBe(true);
    expect(created).toContain('predictions:{"userId":1,"matchId":1,"cycle":1,"innings":1,"over":1}');
  });

  it('R7 aborts when index creation fails', async () => {
    const db = { collection: () => ({ createIndex: async () => { throw new Error('no perms'); } }) };
    await expect(ensureIndexes(db)).rejects.toThrow(/Index creation failed.*no perms/);
  });

  it('R7 seed inserts the demo match, 22 players and the admin once, and a second run changes nothing', async () => {
    const db = idempotentDb();
    const env = { ADMIN_EMAIL: 'Root@Example.com', ADMIN_PASSWORD: 'seed-pw-1' };
    expect(await seedIfEmpty({ db, env, clock: createFakeClock(1000) })).toEqual({ seeded: true });
    const snapshot = JSON.stringify(db.data);
    expect(db.data.matches.map((m) => m._id)).toEqual(['demo']);
    expect(db.data.players).toHaveLength(22);
    expect(db.data.users).toHaveLength(1);
    expect(await seedIfEmpty({ db, env })).toEqual({ seeded: false });
    expect(JSON.stringify(db.data)).toBe(snapshot);
  });

  it('R7 seed does nothing when any collection already holds data', async () => {
    const db = idempotentDb({ chats: [{ matchId: 'demo' }] });
    expect(await seedIfEmpty({ db, env: {} })).toEqual({ seeded: false });
    expect(db.data.matches).toHaveLength(0);
  });

  describe('balls-since route', () => {
    const match = { id: 'demo' };
    const matches = { list: () => [match], findById: (id) => (id === 'demo' ? match : null) };
    const all = [4, 2, 1, 3, 5].map((seq) => ({ seq }));
    const balls = { listSince: (_id, since) => all.filter((b) => b.seq > since).sort((a, b) => a.seq - b.seq) };
    const app = createApp({
      webDist: '.',
      apiRouters: [
        matchesRouter({ matches, players: { listForMatch: () => ({}) }, simulator: { peek: () => null } }),
        ballsRouter({ matches, balls }),
      ],
    });

    it('R7 returns balls with seq > since ascending, empty when none', async () => {
      let res = await request(app).get('/api/matches/demo/balls?since=2');
      expect(res.status).toBe(200);
      expect(res.body.balls.map((b) => b.seq)).toEqual([3, 4, 5]);
      res = await request(app).get('/api/matches/demo/balls?since=5');
      expect(res.body.balls).toEqual([]);
      res = await request(app).get('/api/matches/demo/balls?since=0');
      expect(res.body.balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
    });

    it.each(['-1', 'x', '1.5', '2147483648'])('R7 rejects since=%s with 400 VALIDATION', async (v) => {
      const res = await request(app).get(`/api/matches/demo/balls?since=${v}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    });

    it('R7 returns 404 NOT_FOUND for an unknown match', async () => {
      const res = await request(app).get('/api/matches/none/balls?since=0');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });
  });
});
