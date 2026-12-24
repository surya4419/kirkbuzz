import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { createApp } from '../../server/src/app.js';
import { authRouter } from '../../server/src/routes/auth.js';
import { simulateRouter } from '../../server/src/routes/simulate.js';
import { createSimulator } from '../../server/src/sim/simulator.js';
import { createFakeClock } from '../../server/src/lib/clock.js';

const SECRET = 'test-secret-for-auth-tests';
const ROUNDS = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

/** In-memory user store; stores emails as given by the service (already normalised). */
function createUsers() {
  const rows = [];
  let n = 0;
  return {
    rows,
    findByEmail: async (email) => rows.find((u) => u.email === email) ?? null,
    findById: async (id) => rows.find((u) => u.id === id) ?? null,
    create: async (doc) => {
      const u = { id: `u${++n}`, ...doc };
      rows.push(u);
      return u;
    },
  };
}

/** In-memory ball store for the real simulator. */
function createStore() {
  const balls = [];
  return {
    balls,
    maxSeq: async () => balls.reduce((m, b) => Math.max(m, b.seq), 0),
    lastBalls: async (_id, n) => balls.slice(-n),
    insertBall: async (b) => {
      balls.push(b);
    },
  };
}

let users;
let store;
let clock;
let simulator;
let app;

async function addAdmin() {
  return users.create({
    email: 'admin@example.com',
    passwordHash: await bcrypt.hash('adminpass1', ROUNDS),
    name: 'admin',
    role: 'admin',
  });
}

const login = (email, password) => request(app).post('/api/auth/login').send({ email, password });
// The contract body is { email, password, name }; tests that are not about name send a default one.
const signup = (body) => request(app).post('/api/auth/signup').send('name' in body ? body : { name: 'Fan', ...body });

beforeEach(() => {
  users = createUsers();
  store = createStore();
  clock = createFakeClock(Date.now());
  simulator = createSimulator({
    store,
    clock,
    rng: () => 0.5,
    isKnownMatch: (id) => id === 'demo',
    timers: { setTimeout: () => 0, clearTimeout: () => {} }, // the loop never ticks on its own here
  });
  app = createApp({
    webDist: '.',
    apiRouters: [
      authRouter({ users, secret: SECRET, clock, rounds: ROUNDS }),
      simulateRouter({ simulator, secret: SECRET, users }),
    ],
  });
});

describe('A1 signup and login success', () => {
  it('A1 signup returns {token,user} with role fan and login returns {token,user}', async () => {
    const s = await signup({ email: 'Fan@Example.com', password: 'password1', name: 'Fan' });
    expect(s.status).toBe(201);
    expect(typeof s.body.token).toBe('string');
    expect(s.body.user).toEqual({ id: s.body.user.id, email: 'fan@example.com', role: 'fan', name: 'Fan' });
    expect(users.rows).toHaveLength(1);
    expect(users.rows[0].passwordHash).not.toBe('password1');
    expect(await bcrypt.compare('password1', users.rows[0].passwordHash)).toBe(true);

    const l = await login('fan@example.com', 'password1');
    expect(l.status).toBe(200);
    expect(typeof l.body.token).toBe('string');
    expect(l.body.user.id).toBe(s.body.user.id);
    expect(l.body.user.role).toBe('fan');
  });

  it('A1 signup ignores a role in the request body', async () => {
    const s = await signup({ email: 'sneaky@example.com', password: 'password1', role: 'admin' });
    expect(s.status).toBe(201);
    expect(s.body.user.role).toBe('fan');
    expect(users.rows[0].role).toBe('fan');
  });
});

describe('A2 EMAIL_TAKEN', () => {
  it('A2 duplicate email in any letter case returns 409 EMAIL_TAKEN and creates no user', async () => {
    await signup({ email: 'dup@example.com', password: 'password1' });
    const before = JSON.stringify(users.rows);
    for (const email of ['dup@example.com', 'DUP@Example.COM']) {
      const res = await signup({ email, password: 'otherpass1' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EMAIL_TAKEN');
    }
    expect(users.rows).toHaveLength(1);
    expect(JSON.stringify(users.rows)).toBe(before);
  });
});

describe('A3 validation errors', () => {
  it.each([
    ['missing email', { password: 'password1' }, 'email'],
    ['malformed email', { email: 'not-an-email', password: 'password1' }, 'email'],
    ['short password', { email: 'a@example.com', password: 'short' }, 'password'],
    ['73-char password', { email: 'a@example.com', password: 'x'.repeat(73) }, 'password'],
    ['missing password', { email: 'a@example.com' }, 'password'],
    ['missing name', { email: 'a@example.com', password: 'password1', name: undefined }, 'name'],
    ['blank name', { email: 'a@example.com', password: 'password1', name: '   ' }, 'name'],
  ])('A3 %s returns 400 VALIDATION listing the field and creates no user', async (_n, body, field) => {
    const res = await signup(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.fields.map((f) => f.path)).toContain(field);
    expect(users.rows).toHaveLength(0);
  });

  it('A3 lists every invalid field when both are bad', async () => {
    const res = await signup({ email: 'bad', password: 'x' });
    expect(res.status).toBe(400);
    expect(new Set(res.body.error.fields.map((f) => f.path))).toEqual(new Set(['email', 'password']));
  });

  it('A3 accepts the boundary password lengths 8 and 72', async () => {
    expect((await signup({ email: 'a@example.com', password: 'x'.repeat(8) })).status).toBe(201);
    expect((await signup({ email: 'b@example.com', password: 'x'.repeat(72) })).status).toBe(201);
  });
});

describe('A4 identical login failures', () => {
  it('A4 wrong password and unknown email return the same 401 body', async () => {
    await signup({ email: 'known@example.com', password: 'password1' });
    const wrong = await login('known@example.com', 'wrongpass1');
    const unknown = await login('nobody@example.com', 'wrongpass1');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe('UNAUTHORIZED');
    expect(unknown.body).toEqual(wrong.body);
  });
});

describe('A5 JWT expiry', () => {
  it('A5 token expires exactly 7 days after issue', async () => {
    const s = await signup({ email: 'exp@example.com', password: 'password1' });
    const p = jwt.decode(s.body.token);
    expect(p.exp - p.iat).toBe(604800);
    expect(p.iat).toBe(Math.floor(clock.now() / 1000));
  });

  it('A5 a token issued just under 7 days ago works and one just over 7 days ago gets 401', async () => {
    await addAdmin();
    const realNow = Date.now();
    clock.set(realNow - 7 * DAY_MS + 60_000);
    const fresh = (await login('admin@example.com', 'adminpass1')).body.token;
    clock.set(realNow - 7 * DAY_MS - 60_000);
    const stale = (await login('admin@example.com', 'adminpass1')).body.token;

    const ok = await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${fresh}`).send({ action: 'step' });
    expect(ok.status).toBe(200);
    const expired = await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${stale}`).send({ action: 'step' });
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('A6 login limiter', () => {
  it('A6 the 6th attempt after 5 failures in 15 minutes gets 429 with Retry-After; successes are not counted', async () => {
    await signup({ email: 'lim@example.com', password: 'password1' });
    for (let i = 0; i < 3; i++) expect((await login('lim@example.com', 'wrongpass1')).status).toBe(401);
    for (let i = 0; i < 5; i++) expect((await login('lim@example.com', 'password1')).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await login('lim@example.com', 'wrongpass1')).status).toBe(401);

    const blocked = await login('lim@example.com', 'password1');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    const retry = Number(blocked.headers['retry-after']);
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(900);

    // Another email from the same IP is a different key.
    expect((await login('other@example.com', 'wrongpass1')).status).toBe(401);

    clock.advance(15 * 60 * 1000 + 1000);
    expect((await login('lim@example.com', 'password1')).status).toBe(200);
  });

  it('A6 unknown-email failures are limited too, case-insensitively by email', async () => {
    for (let i = 0; i < 5; i++) expect((await login(i % 2 ? 'GHOST@example.com' : 'ghost@example.com', 'wrongpass1')).status).toBe(401);
    const blocked = await login('ghost@example.com', 'wrongpass1');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });
});

describe('A7 admin route and public shape', () => {
  const simulate = (id, token, body = { action: 'step' }) => {
    const r = request(app).post(`/api/matches/${id}/simulate`);
    if (token) r.set('Authorization', `Bearer ${token}`);
    return r.send(body);
  };

  async function tokens() {
    await addAdmin();
    const admin = (await login('admin@example.com', 'adminpass1')).body.token;
    const fan = (await signup({ email: 'fan@example.com', password: 'password1' })).body.token;
    return { admin, fan };
  }

  it('A7 missing, malformed and tampered tokens get 401; a fan gets 403', async () => {
    const { fan, admin } = await tokens();
    for (const res of [
      await simulate('demo', null),
      await request(app).post('/api/matches/demo/simulate').set('Authorization', 'Token abc').send({ action: 'step' }),
      await simulate('demo', `${admin}x`),
    ]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
    const forbidden = await simulate('demo', fan);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
    expect(store.balls).toHaveLength(0);
  });

  it('A7 admin simulate step and wicket return { status, seq } and advance Seq by one', async () => {
    const { admin } = await tokens();
    await simulator.start();
    const a = await simulate('demo', admin);
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ status: 'running', seq: 1 });
    const b = await simulate('demo', admin, { action: 'wicket' });
    expect(b.body).toEqual({ status: 'running', seq: 2 });
    expect(store.balls[1].wicket).toBe(true);
    expect(store.balls.map((x) => x.seq)).toEqual([1, 2]);
    simulator.stop();
  });
  it('A7 admin pause and start report the status; reset keeps Seq rising', async () => {
    const { admin } = await tokens();
    await simulator.start();
    expect((await simulate('demo', admin, { action: 'pause' })).body.status).toBe('paused');
    expect((await simulate('demo', admin, { action: 'step' })).body).toEqual({ status: 'paused', seq: 1 });
    expect((await simulate('demo', admin, { action: 'start' })).body.status).toBe('running');
    expect((await simulate('demo', admin, { action: 'reset' })).body).toEqual({ status: 'running', seq: 1 });
    expect((await simulate('demo', admin, { action: 'step' })).body.seq).toBe(2);
    expect(store.balls[1].cycle).toBe(store.balls[0].cycle + 1);
    simulator.stop();
  });

  it('A7 unknown match returns 404 and unsupported action returns 400, with state and Seq unchanged', async () => {
    const { admin } = await tokens();
    await simulate('demo', admin);
    const before = JSON.stringify({ balls: store.balls, state: simulator.peek('demo') });

    const nf = await simulate('nope', admin);
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe('NOT_FOUND');

    const bad = await simulate('demo', admin, { action: 'explode' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION');

    const missing = await simulate('demo', admin, {});
    expect(missing.status).toBe(400);

    expect(JSON.stringify({ balls: store.balls, state: simulator.peek('demo') })).toBe(before);
    expect((await simulate('demo', admin)).body.seq).toBe(2);
  });

  it('A7 no response contains passwordHash', async () => {
    const { admin, fan } = await tokens();
    const responses = [
      await signup({ email: 'new@example.com', password: 'password1' }),
      await signup({ email: 'new@example.com', password: 'password1' }),
      await signup({ email: 'bad' }),
      await login('new@example.com', 'password1'),
      await login('new@example.com', 'wrongpass1'),
      await login('admin@example.com', 'adminpass1'),
      await simulate('demo', admin),
      await simulate('demo', fan),
      await simulate('nope', admin),
    ];
    for (const r of responses) {
      expect(JSON.stringify(r.body)).not.toMatch(/passwordHash/i);
      expect(JSON.stringify(r.body)).not.toContain('$2');
    }
  });
});
