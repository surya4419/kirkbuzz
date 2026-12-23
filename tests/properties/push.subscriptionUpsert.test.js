// Feature: krikbuzz-live, Property 40: Push subscription upsert
// **Validates: Requirements 17.5**
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { pushRouter } from '../../server/src/routes/push.js';
import { createPushService } from '../../server/src/services/push.js';

const SECRET = 'test-secret-push-upsert';
const silent = { log() {}, warn() {}, error() {} };
const tok = (sub) => jwt.sign({ sub }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

/** In-memory store with upsert-by-endpoint semantics (unique endpoint). */
function memStore() {
  const map = new Map();
  return {
    map,
    upsert: async ({ endpoint, keys, userId }) => {
      map.set(endpoint, { endpoint, keys, userId });
    },
    list: async () => [...map.values()],
    remove: async (endpoint) => {
      map.delete(endpoint);
    },
  };
}

function setup() {
  const store = memStore();
  const push = createPushService({
    config: { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:a@b.co' },
    store,
    webpush: { setVapidDetails() {}, sendNotification: async () => {} },
    log: silent,
  });
  const users = {
    findById: async (id) =>
      id === 'admin1' ? { id, role: 'admin' } : /^fan\d+$/.test(id) ? { id, role: 'fan' } : null,
  };
  const app = createApp({ webDist: '.', apiRouters: [pushRouter({ push, users, secret: SECRET })] });
  return { store, push, app };
}

const keyArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/);
const subArb = fc.record({
  endpoint: fc.integer({ min: 0, max: 4 }).map((n) => `https://push.example.com/send/${n}`),
  keys: fc.record({ p256dh: keyArb, auth: keyArb }),
  userId: fc.integer({ min: 0, max: 3 }).map((n) => `fan${n}`),
});

describe('Property 40: Push subscription upsert', () => {
  it('saveSubscription keeps exactly one entry per endpoint with the latest keys and user', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(subArb, { maxLength: 25 }), async (calls) => {
        const { store, push } = setup();
        const latest = new Map();
        for (const c of calls) {
          await push.saveSubscription(c);
          latest.set(c.endpoint, c);
        }
        const stored = await store.list();
        expect(stored).toHaveLength(latest.size);
        expect(new Set(stored.map((s) => s.endpoint)).size).toBe(stored.length);
        for (const s of stored) {
          const want = latest.get(s.endpoint);
          expect(s.keys).toEqual(want.keys);
          expect(s.userId).toBe(want.userId);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('POST /push/subscribe by fans upserts per endpoint (latest wins)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(subArb, { minLength: 1, maxLength: 8 }), async (calls) => {
        const { store, app } = setup();
        const latest = new Map();
        for (const c of calls) {
          const res = await request(app)
            .post('/api/push/subscribe')
            .set('Authorization', `Bearer ${tok(c.userId)}`)
            .send({ endpoint: c.endpoint, keys: c.keys });
          expect(res.status).toBe(201);
          latest.set(c.endpoint, c);
        }
        const stored = await store.list();
        expect(stored).toHaveLength(latest.size);
        for (const s of stored) {
          const want = latest.get(s.endpoint);
          expect(s.keys).toEqual(want.keys);
          expect(s.userId).toBe(want.userId);
        }
      }),
      { numRuns: 25 },
    );
  }, 60000);

  it('rejects invalid subscriptions (400), guests (401), admins (403) and stores nothing', async () => {
    const badEndpoint = fc.oneof(
      fc.integer({ min: 0, max: 9 }).map((n) => `http://push.example.com/${n}`),
      fc.constantFrom('', 'not a url', 'ftp://x.example.com/a', 'push.example.com/abc'),
    );
    const goodKeys = fc.record({ p256dh: keyArb, auth: keyArb });
    const invalidBody = fc.oneof(
      fc.record({ endpoint: badEndpoint, keys: goodKeys }),
      fc.record({ endpoint: fc.constant('https://push.example.com/ok') }),
      fc.record({ endpoint: fc.constant('https://push.example.com/ok'), keys: fc.record({ p256dh: keyArb }) }),
      fc.record({ endpoint: fc.constant('https://push.example.com/ok'), keys: fc.record({ auth: keyArb }) }),
      fc.record({ endpoint: fc.constant('https://push.example.com/ok'), keys: fc.constant({}) }),
      fc.record({ keys: goodKeys }),
    );
    await fc.assert(
      fc.asyncProperty(invalidBody, subArb, async (bad, good) => {
        const { store, app } = setup();
        const post = (t, body) => {
          const r = request(app).post('/api/push/subscribe');
          if (t) r.set('Authorization', `Bearer ${t}`);
          return r.send(body);
        };
        const r400 = await post(tok('fan1'), bad);
        expect(r400.status).toBe(400);
        const body = { endpoint: good.endpoint, keys: good.keys };
        expect((await post(null, body)).status).toBe(401);
        expect((await post(tok('admin1'), body)).status).toBe(403);
        expect(await store.list()).toHaveLength(0);
      }),
      { numRuns: 40 },
    );
  }, 60000);
});
