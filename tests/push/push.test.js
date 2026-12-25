// Push unit tests PUSH-1..PUSH-10 (Requirements 17.5, 17.7, 17.8).
import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { pushRouter } from '../../server/src/routes/push.js';
import { createPushService, SEND_TIMEOUT_MS } from '../../server/src/services/push.js';
import { createSimulator } from '../../server/src/sim/simulator.js';

const SECRET = 'test-secret-push';
const CONFIG = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:a@b.co' };
const silent = () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() });
const tokenFor = (id) => jwt.sign({ sub: id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

function memoryStore(endpoints = []) {
  const rows = new Map(endpoints.map((e) => [e, { endpoint: e, keys: { p256dh: 'p', auth: 'a' } }]));
  return {
    rows,
    upsert: vi.fn(async ({ endpoint, keys, userId }) => {
      rows.set(endpoint, { endpoint, keys, userId });
    }),
    list: async () => [...rows.values()],
    remove: vi.fn(async (endpoint) => {
      rows.delete(endpoint);
    }),
  };
}

const err = (statusCode) => Object.assign(new Error(`status ${statusCode}`), { statusCode });

function build({ endpoints = [], send = async () => ({}), timeoutMs } = {}) {
  const store = memoryStore(endpoints);
  const webpush = { setVapidDetails: vi.fn(), sendNotification: vi.fn(send) };
  const log = silent();
  const service = createPushService({ config: CONFIG, store, webpush, log, timeoutMs });
  return { store, webpush, log, service };
}

afterEach(() => vi.useRealTimers());

describe('push service', () => {
  it('PUSH-1 notifyWicket sends to every subscription in parallel (Req 17.5)', async () => {
    const releases = [];
    const { service, webpush } = build({
      endpoints: ['https://e/1', 'https://e/2', 'https://e/3'],
      send: () => new Promise((resolve) => releases.push(resolve)),
    });
    const done = service.notifyWicket({ matchId: 'demo', commentary: 'OUT' });
    await vi.waitFor(() => expect(webpush.sendNotification).toHaveBeenCalledTimes(3)); // all started before any finished
    releases.forEach((r) => r({}));
    await done;
    const targets = webpush.sendNotification.mock.calls.map((c) => c[0].endpoint).sort();
    expect(targets).toEqual(['https://e/1', 'https://e/2', 'https://e/3']);
  });

  it('PUSH-2 a 410 deletes that subscription and sending continues (Req 17.7)', async () => {
    const { service, store, webpush } = build({
      endpoints: ['https://e/gone', 'https://e/ok1', 'https://e/ok2'],
      send: async (sub) => {
        if (sub.endpoint === 'https://e/gone') throw err(410);
        return {};
      },
    });
    await service.notifyWicket({ matchId: 'demo' });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(3);
    expect(store.remove).toHaveBeenCalledTimes(1);
    expect(store.remove).toHaveBeenCalledWith('https://e/gone');
    expect([...store.rows.keys()].sort()).toEqual(['https://e/ok1', 'https://e/ok2']);
  });

  it('PUSH-3 a 404 also deletes the subscription (Req 17.7)', async () => {
    const { service, store } = build({
      endpoints: ['https://e/404', 'https://e/ok'],
      send: async (sub) => {
        if (sub.endpoint === 'https://e/404') throw err(404);
        return {};
      },
    });
    await service.notifyWicket({ matchId: 'demo' });
    expect(store.remove).toHaveBeenCalledWith('https://e/404');
    expect([...store.rows.keys()]).toEqual(['https://e/ok']);
  });

  it('PUSH-4 other errors are logged and do not delete (Req 17.7)', async () => {
    const { service, store, log, webpush } = build({
      endpoints: ['https://e/500', 'https://e/ok'],
      send: async (sub) => {
        if (sub.endpoint === 'https://e/500') throw err(500);
        return {};
      },
    });
    await expect(service.notifyWicket({ matchId: 'demo' })).resolves.toBeUndefined();
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(store.remove).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
    expect(store.rows.size).toBe(2);
  });

  it('PUSH-5 a send that never resolves is abandoned after 4 s while others complete (Req 17.8)', async () => {
    vi.useFakeTimers();
    expect(SEND_TIMEOUT_MS).toBe(4000);
    const { service, store, log, webpush } = build({
      endpoints: ['https://e/hang', 'https://e/ok'],
      send: (sub) => (sub.endpoint === 'https://e/hang' ? new Promise(() => {}) : Promise.resolve({})),
    });
    let settled = false;
    const done = service.notifyWicket({ matchId: 'demo' }).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(3999);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(settled).toBe(true);
    expect(store.remove).not.toHaveBeenCalled(); // a timeout is not a gone subscription
    expect(log.warn).toHaveBeenCalled();
  });
});

describe('push outside the critical path', () => {
  it('PUSH-6 afterBall returns synchronously without awaiting sends (Req 17.8)', () => {
    const { service, webpush } = build({
      endpoints: ['https://e/1'],
      send: () => new Promise(() => {}),
    });
    const ret = service.hooks.afterBall({ matchId: 'demo', record: { wicket: true, commentary: 'OUT' } });
    expect(ret).toBeUndefined(); // not a promise: nothing for the caller to await
    expect(webpush.sendNotification).not.toHaveBeenCalled(); // store.list is still pending, proving no sync wait
  });

  it('PUSH-6b afterBall ignores non-wicket balls', async () => {
    const { service, webpush } = build({ endpoints: ['https://e/1'] });
    service.hooks.afterBall({ matchId: 'demo', record: { wicket: false } });
    await new Promise((r) => setTimeout(r, 5));
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  it('PUSH-7 a never-resolving push does not delay the simulator wicket delivery (Req 17.8)', async () => {
    const { service, webpush } = build({
      endpoints: ['https://e/1'],
      send: () => new Promise(() => {}),
    });
    const balls = [];
    const store = {
      maxSeq: async () => 0,
      lastBalls: async () => [],
      insertBall: async (r) => void balls.push(r),
    };
    const sim = createSimulator({ store, hooks: service.hooks, onError: (e) => { throw e; } });
    const result = await Promise.race([
      sim.simulate('demo', 'wicket'),
      new Promise((resolve) => setTimeout(() => resolve('STUCK'), 1000)),
    ]);
    expect(result).toMatchObject({ seq: 1 }); // loop not started, so status is 'paused'
    expect(balls).toHaveLength(1);
    expect(balls[0].wicket).toBe(true);
    await vi.waitFor(() => expect(webpush.sendNotification).toHaveBeenCalledTimes(1));
  });
});

describe('push disabled mode', () => {
  const makeApp = (service) =>
    createApp({
      webDist: '.',
      apiRouters: [
        pushRouter({
          push: service,
          users: { findById: async (id) => ({ id, role: 'fan', displayName: 'Asha' }) },
          secret: SECRET,
        }),
      ],
    });

  it('PUSH-8 without VAPID keys: no crash, routes return 503 PUSH_DISABLED (Req 17.7)', async () => {
    const webpush = { setVapidDetails: vi.fn(), sendNotification: vi.fn() };
    const service = createPushService({ config: {}, store: memoryStore(), webpush, log: silent() });
    expect(service.enabled).toBe(false);
    expect(webpush.setVapidDetails).not.toHaveBeenCalled();
    await expect(service.notifyWicket({})).resolves.toBeUndefined();
    expect(() => service.hooks.afterBall?.({ matchId: 'demo', record: { wicket: true } })).not.toThrow();

    const app = makeApp(service);
    const key = await request(app).get('/api/push/public-key');
    expect(key.status).toBe(503);
    expect(key.body.error?.code ?? key.body.code).toBe('PUSH_DISABLED');
    const sub = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${tokenFor('fan1')}`)
      .send({ endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } });
    expect(sub.status).toBe(503);
    expect(sub.body.error?.code ?? sub.body.code).toBe('PUSH_DISABLED');
  });
});

describe('POST /api/push/subscribe', () => {
  function setup() {
    const users = new Map([
      ['fan1', { id: 'fan1', role: 'fan', displayName: 'Asha' }],
      ['admin1', { id: 'admin1', role: 'admin', displayName: 'Boss' }],
    ]);
    const { service, store } = build();
    const app = createApp({
      webDist: '.',
      apiRouters: [pushRouter({ push: service, users: { findById: async (id) => users.get(id) ?? null }, secret: SECRET })],
    });
    const post = (token, body) => {
      const r = request(app).post('/api/push/subscribe');
      return (token ? r.set('Authorization', `Bearer ${token}`) : r).send(body);
    };
    return { post, store };
  }
  const body = (endpoint = 'https://push.example/abc', auth = 'a1') => ({ endpoint, keys: { p256dh: 'p1', auth } });

  it('PUSH-9 a guest gets 401 and stores nothing; an admin (fan rights) may subscribe', async () => {
    const { post, store } = setup();
    expect((await post(null, body())).status).toBe(401);
    expect(store.upsert).not.toHaveBeenCalled();
    expect((await post(tokenFor('admin1'), body('https://push.example/adm'))).status).toBe(201);
  });

  it('PUSH-10 fan subscribe returns 201, stores within 2 s, and upserts by endpoint (Req 17.5)', async () => {
    const { post, store } = setup();
    const started = Date.now();
    const res = await post(tokenFor('fan1'), body());
    expect(res.status).toBe(201);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(store.rows.get('https://push.example/abc')).toMatchObject({
      keys: { p256dh: 'p1', auth: 'a1' },
      userId: 'fan1',
    });

    const again = await post(tokenFor('fan1'), body('https://push.example/abc', 'a2'));
    expect(again.status).toBe(201);
    expect(store.rows.size).toBe(1);
    expect(store.rows.get('https://push.example/abc').keys.auth).toBe('a2');

    await post(tokenFor('fan1'), body('https://push.example/other'));
    expect(store.rows.size).toBe(2);
  });

  it('PUSH-10b rejects a non-https endpoint with 400', async () => {
    const { post, store } = setup();
    const res = await post(tokenFor('fan1'), body('http://push.example/abc'));
    expect(res.status).toBe(400);
    expect(store.upsert).not.toHaveBeenCalled();
  });
});

describe('wicket notification text', () => {
  it('names the batter, the dismissal and the score from the stored ball', async () => {
    const { wicketPayload } = await import('../../server/src/services/push.js');
    const p = wicketPayload({
      matchId: 'demo', batter: 'R. Varma', bowler: 'K. Das', wicket: true,
      dismissal: { type: 'caught', player: 'R. Varma' },
      score: { runs: 58, wickets: 3, overs: '6.2' }, commentary: 'Varma holes out to deep midwicket.',
    });
    expect(p.title).toBe('Wicket! R. Varma c K. Das');
    expect(p.body).toBe('58/3 (6.2 ov) · Varma holes out to deep midwicket.');
    expect(p.tag).toBe('wicket-demo');
    const runOut = wicketPayload({ matchId: 'demo', bowler: 'K. Das', dismissal: { type: 'runout', player: 'S. Iyer' }, score: { runs: 9, wickets: 1, overs: '1.4' } });
    expect(runOut.title).toBe('Wicket! S. Iyer run out');
  });
});
