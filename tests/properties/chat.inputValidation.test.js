// Feature: krikbuzz-live, Property 25: Chat and ask input validation
// **Validates: Requirements 11.2, 13.2**
// Chat length rule (1..200) and ask length rule (1..300), both after trim.
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { chatRouter } from '../../server/src/routes/chat.js';
import { askRouter } from '../../server/src/routes/ask.js';

const SECRET = 'test-secret-chat-validation';
const MATCH = 'demo';
const token = jwt.sign({ sub: 'fan1' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

function setup() {
  const stored = [];
  const broadcast = [];
  const calls = { post: 0 };
  const chat = {
    post: async ({ userId, matchId, text }) => {
      calls.post += 1;
      const message = { id: String(stored.length + 1), userId, matchId, text };
      stored.push(message);
      broadcast.push(message);
      return message;
    },
    list: async () => stored,
  };
  const app = createApp({
    webDist: '.',
    apiRouters: [
      chatRouter({
        chat,
        users: { findById: async (id) => (id === 'fan1' ? { id, role: 'fan' } : null) },
        secret: SECRET,
        isKnownMatch: (id) => id === MATCH,
      }),
    ],
  });
  const post = (body) =>
    request(app).post(`/api/matches/${MATCH}/chat`).set('Authorization', `Bearer ${token}`).send(body);
  return { post, stored, broadcast, calls };
}

const WS = [' ', '\t', '\n', '\r', '\u00a0', '\u2003', '\u3000'];
const wsArb = fc.array(fc.constantFrom(...WS), { maxLength: 6 }).map((a) => a.join(''));
// Non-whitespace BMP characters, including Devanagari and Telugu.
const charArb = fc.oneof(
  fc.constantFrom('a', 'Z', '7', '!', 'é', 'ñ', '漢'),
  fc.integer({ min: 0x0905, max: 0x0939 }).map((c) => String.fromCharCode(c)),
  fc.integer({ min: 0x0c05, max: 0x0c39 }).map((c) => String.fromCharCode(c)),
);
const core = (min, max) =>
  fc.array(charArb, { minLength: min, maxLength: max }).map((a) => a.join(''));

const expectRejected = (res, s) => {
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe('VALIDATION');
  expect(s.calls.post).toBe(0);
  expect(s.stored).toHaveLength(0);
  expect(s.broadcast).toHaveLength(0);
};

describe('Property 25: Chat and ask input validation (chat length rule)', () => {
  it('accepts text whose trimmed length is 1..200 (201) and stores the trimmed text', async () => {
    await fc.assert(
      fc.asyncProperty(wsArb, core(1, 200), wsArb, async (pre, body, post) => {
        const s = setup();
        const res = await s.post({ text: pre + body + post });
        expect(res.status).toBe(201);
        expect(res.body.message.text).toBe(body);
        expect(s.stored).toHaveLength(1);
        expect(s.stored[0].text).toBe(body);
      }),
      { numRuns: 60 },
    );
  });

  it('accepts the boundary lengths 1 and 200 and rejects 201', async () => {
    for (const [n, ok] of [[1, true], [200, true], [201, false]]) {
      const s = setup();
      const res = await s.post({ text: 'x'.repeat(n) });
      if (ok) expect(res.status).toBe(201);
      else expectRejected(res, s);
    }
  });

  it('rejects empty and whitespace-only text with 400 VALIDATION and no side effects', async () => {
    await fc.assert(
      fc.asyncProperty(wsArb, async (text) => {
        const s = setup();
        expectRejected(await s.post({ text }), s);
      }),
      { numRuns: 40 },
    );
  });

  it('rejects text longer than 200 after trim, even when padding makes the raw string shorter or longer', async () => {
    await fc.assert(
      fc.asyncProperty(wsArb, core(201, 260), wsArb, async (pre, body, post) => {
        const s = setup();
        expectRejected(await s.post({ text: pre + body + post }), s);
      }),
      { numRuns: 40 },
    );
  });

  it('rejects non-string and missing text with 400 VALIDATION and no side effects', async () => {
    const bad = fc.oneof(
      fc.integer(),
      fc.double({ noNaN: true }),
      fc.boolean(),
      fc.constant(null),
      fc.array(fc.string(), { maxLength: 3 }),
      fc.dictionary(fc.string({ maxLength: 4 }), fc.string({ maxLength: 4 }), { maxKeys: 2 }),
    );
    await fc.assert(
      fc.asyncProperty(bad, async (text) => {
        const s = setup();
        expectRejected(await s.post({ text }), s);
      }),
      { numRuns: 40 },
    );
    const s1 = setup();
    expectRejected(await s1.post({}), s1);
    const s2 = setup();
    expectRejected(await s2.post({ other: 'hello' }), s2);
  });
});

function setupAsk() {
  const calls = { ask: 0 };
  const asked = [];
  const ask = {
    ask: async ({ question }) => {
      calls.ask += 1;
      asked.push(question);
      return { answer: 'ok', grounded: false, evidence: [] };
    },
  };
  const app = createApp({
    webDist: '.',
    apiRouters: [
      askRouter({
        ask,
        users: { findById: async (id) => (id === 'fan1' ? { id, role: 'fan' } : null) },
        secret: SECRET,
        isKnownMatch: (id) => id === MATCH,
      }),
    ],
  });
  const post = (body) =>
    request(app).post(`/api/matches/${MATCH}/ask`).set('Authorization', `Bearer ${token}`).send(body);
  return { post, calls, asked };
}

describe('Property 25: Chat and ask input validation (ask length rule)', () => {
  it('accepts questions whose trimmed length is 1..300 and passes the trimmed text on', async () => {
    await fc.assert(
      fc.asyncProperty(wsArb, core(1, 300), wsArb, async (pre, body, post) => {
        const s = setupAsk();
        const res = await s.post({ question: pre + body + post });
        expect(res.status).toBe(200);
        expect(s.asked).toEqual([body]);
      }),
      { numRuns: 40 },
    );
  });

  it('accepts the boundary lengths 1 and 300 and rejects 301', async () => {
    for (const [n, ok] of [[1, true], [300, true], [301, false]]) {
      const s = setupAsk();
      const res = await s.post({ question: 'x'.repeat(n) });
      if (ok) expect(res.status).toBe(200);
      else {
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION');
        expect(s.calls.ask).toBe(0);
      }
    }
  });

  it('rejects empty, whitespace-only, too long, non-string and missing questions before the pipeline', async () => {
    const bad = fc.oneof(
      wsArb,
      core(301, 340),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.array(fc.string(), { maxLength: 3 }),
    );
    await fc.assert(
      fc.asyncProperty(bad, async (question) => {
        const s = setupAsk();
        const res = await s.post({ question });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION');
        expect(s.calls.ask).toBe(0);
      }),
      { numRuns: 40 },
    );
    const s = setupAsk();
    expect((await s.post({})).status).toBe(400);
    expect(s.calls.ask).toBe(0);
  });
});