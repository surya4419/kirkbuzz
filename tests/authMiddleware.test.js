import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createSlidingLimiter } from '../server/src/lib/limiter.js';
import { createFakeClock } from '../server/src/lib/clock.js';
import { createRequireAuth } from '../server/src/middleware/requireAuth.js';
import { requireRole } from '../server/src/middleware/requireRole.js';
import { rateLimit } from '../server/src/middleware/rateLimit.js';
import { errorHandler } from '../server/src/middleware/errorHandler.js';

const SECRET = 'test-secret-not-real';
const users = {
  u1: { id: 'u1', email: 'a@x.com', role: 'fan' },
  u2: { id: 'u2', email: 'b@x.com', role: 'admin' },
};
const findUserById = async (id) => users[id] || null;

function build(clock) {
  const app = express();
  const requireAuth = createRequireAuth({ secret: SECRET, findUserById });
  app.get('/me', requireAuth, (req, res) => res.json(req.user));
  app.get('/admin', requireAuth, requireRole('admin'), (req, res) => res.json({ ok: true }));
  const limiter = createSlidingLimiter({ limit: 2, windowMs: 10_000, clock });
  app.get('/limited', rateLimit({ limiter, keyFn: () => 'k' }), (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  return app;
}
const sign = (payload, opts) => jwt.sign(payload, SECRET, { algorithm: 'HS256', ...opts });

describe('limiter', () => {
  it('does not count rejected requests and recovers after the window', () => {
    const clock = createFakeClock(0);
    const l = createSlidingLimiter({ limit: 2, windowMs: 1000, clock });
    expect(l.check('a').allowed).toBe(true);
    clock.advance(400);
    expect(l.check('a').allowed).toBe(true);
    clock.advance(100);
    const r = l.check('a');
    expect(r).toEqual({ allowed: false, retryAfterSec: 1 });
    clock.advance(499); // 999 ms: still blocked; rejections added nothing
    expect(l.check('a').allowed).toBe(false);
    clock.advance(1); // first hit expires at 1000
    expect(l.check('a').allowed).toBe(true);
    expect(l.check('b').allowed).toBe(true);
  });
});

describe('auth middleware', () => {
  const app = build(createFakeClock(0));

  it('401 for missing, malformed, tampered, expired, unknown-user tokens', async () => {
    const tampered = sign({ sub: 'u1' }, { expiresIn: 60 }).slice(0, -2) + 'xx';
    const expired = sign({ sub: 'u1', exp: Math.floor(Date.now() / 1000) - 10 });
    const wrongSecret = jwt.sign({ sub: 'u1' }, 'other-secret');
    const cases = [
      undefined,
      'Bearer',
      'Bearer not.a.jwt',
      'Basic abc',
      `Bearer ${tampered}`,
      `Bearer ${expired}`,
      `Bearer ${wrongSecret}`,
      `Bearer ${sign({ sub: 'ghost' }, { expiresIn: 60 })}`,
    ];
    for (const h of cases) {
      const req = request(app).get('/me');
      const res = await (h ? req.set('Authorization', h) : req);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('takes the role from the stored record, not the token', async () => {
    const t = sign({ sub: 'u1', role: 'admin' }, { expiresIn: 60 });
    const me = await request(app).get('/me').set('Authorization', `Bearer ${t}`);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: 'u1', role: 'fan' });
    const adm = await request(app).get('/admin').set('Authorization', `Bearer ${t}`);
    expect(adm.status).toBe(403);
    expect(adm.body.error.code).toBe('FORBIDDEN');
  });

  it('admin passes requireRole', async () => {
    const t = sign({ sub: 'u2' }, { expiresIn: 60 });
    const res = await request(app).get('/admin').set('Authorization', `Bearer ${t}`);
    expect(res.status).toBe(200);
  });

  it('rateLimit answers 429 RATE_LIMITED with Retry-After', async () => {
    await request(app).get('/limited');
    await request(app).get('/limited');
    const res = await request(app).get('/limited');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });
});
