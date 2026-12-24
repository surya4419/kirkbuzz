import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import express from 'express';
import request from 'supertest';
import { authRouter } from '../../server/src/routes/auth.js';
import { errorHandler } from '../../server/src/middleware/errorHandler.js';
import { toPublicUser } from '../../server/src/services/auth.js';

// In-memory user store with case-insensitive email lookup (emails are stored lower-cased).
function makeApp() {
  const rows = new Map();
  let n = 0;
  const users = {
    async findByEmail(email) {
      return rows.get(String(email).toLowerCase()) ?? null;
    },
    async create(doc) {
      const row = { ...doc, id: `u${++n}` };
      rows.set(doc.email, row);
      return row;
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api', authRouter({ users, secret: 'test-secret', rounds: 4 }));
  app.use(errorHandler);
  return { app, rows };
}

const localPart = fc.stringMatching(/^[a-z][a-z0-9]{0,15}$/);
const domain = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const emailArb = fc.tuple(localPart, domain).map(([l, d]) => `${l}@${d}.com`);
const passwordArb = fc.string({ minLength: 8, maxLength: 72 });
const roleArb = fc.constantFrom('admin', 'fan', 'ADMIN', 'superuser', undefined);

describe('Property 34: Signup, role and public user shape', () => {
  it('valid signups return 201, role fan even when body says admin, and no passwordHash', async () => {
    await fc.assert(
      fc.asyncProperty(emailArb, passwordArb, roleArb, async (email, password, role) => {
        const { app, rows } = makeApp();
        const body = { email, password, name: 'Fan', ...(role === undefined ? {} : { role }) };
        const res = await request(app).post('/api/auth/signup').send(body);
        expect(res.status).toBe(201);
        expect(res.body.user.role).toBe('fan');
        expect(rows.get(email.toLowerCase()).role).toBe('fan');
        expect(typeof res.body.token).toBe('string');
        expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/i);
        expect(Object.keys(res.body.user).sort()).toEqual(['email', 'id', 'name', 'role']);
      }),
      { numRuns: 25 },
    );
  });

  it('toPublicUser never exposes passwordHash and clamps role', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (hash, email, role) => {
        const pub = toPublicUser({ id: 'x', email, passwordHash: hash, role, name: 'd', points: 1, extra: 1 });
        expect(pub).not.toHaveProperty('passwordHash');
        expect(pub).not.toHaveProperty('extra');
        expect(['fan', 'admin']).toContain(pub.role);
      }),
    );
  });

  it('rejects out-of-bounds passwords and emails with 400 and creates no user', async () => {
    const badPassword = fc.oneof(
      fc.string({ minLength: 0, maxLength: 7 }),
      fc.string({ minLength: 73, maxLength: 100 }),
    );
    const badEmail = fc.oneof(
      fc.constant('ab'),
      fc.stringMatching(/^[a-z]{1,20}$/), // no @
      fc.constant(`${'a'.repeat(250)}@x.com`), // > 254
    );
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        badEmail,
        badPassword,
        emailArb,
        passwordArb,
        async (badEmailCase, be, bp, goodEmail, goodPw) => {
          const { app, rows } = makeApp();
          const body = badEmailCase ? { email: be, password: goodPw, name: 'Fan' } : { email: goodEmail, password: bp, name: 'Fan' };
          const res = await request(app).post('/api/auth/signup').send(body);
          expect(res.status).toBe(400);
          expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/i);
          expect(rows.size).toBe(0);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('accepts boundary lengths for password (8 and 72)', async () => {
    const { app } = makeApp();
    for (const [i, len] of [8, 72].entries()) {
      const res = await request(app)
        .post('/api/auth/signup')
        .send({ email: `b${i}@x.com`, password: 'p'.repeat(len), name: 'Fan' });
      expect(res.status).toBe(201);
    }
  });

  it('duplicate emails differing only by case return 409 EMAIL_TAKEN', async () => {
    await fc.assert(
      fc.asyncProperty(emailArb, passwordArb, fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }), async (email, pw, flips) => {
        const { app, rows } = makeApp();
        const first = await request(app).post('/api/auth/signup').send({ email, password: pw, name: 'Fan' });
        expect(first.status).toBe(201);
        const mixed = [...email].map((c, i) => (flips[i % flips.length] ? c.toUpperCase() : c)).join('');
        const second = await request(app).post('/api/auth/signup').send({ email: mixed, password: pw, name: 'Fan' });
        expect(second.status).toBe(409);
        expect(second.body.error?.code ?? second.body.code).toBe('EMAIL_TAKEN');
        expect(rows.size).toBe(1);
      }),
      { numRuns: 20 },
    );
  });
});
