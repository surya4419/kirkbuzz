// Acceptance tests C1-C7 (Requirements 11.1-11.13, 19.3).
// The spec has no separate test sheet for C1-C7, so the cases are mapped as:
//   C1 store + broadcast within 1 s        (11.1)
//   C2 length validation 1..200 after trim (11.2)
//   C3 6th message in 10 s: 429 + Retry-After; Guest 401 (11.3, 11.4)
//   C4 local blocklist hit, no Gemini call (11.5, 11.7)
//   C5 Gemini abuse verdict 422 ABUSE, cached result reused for the same normalised text (11.8, 11.9)
//   C6 Gemini timeout/error falls back to the local result, accepted, not cached (11.10, 11.11)
//   C7 GET returns the 50 newest messages in ascending order (11.13)
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../server/src/app.js';
import { chatRouter } from '../../server/src/routes/chat.js';
import { createChatService } from '../../server/src/services/chat.js';

const SECRET = 'test-secret-c1-c7';
const MATCH = 'demo';
const tokenFor = (id) => jwt.sign({ sub: id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

/** Fake Gemini client: `reply` is a function returning a generate() result, and every call is recorded. */
function fakeGemini(reply = () => ({ ok: true, text: '{"abusive": false}' })) {
  const calls = [];
  return { calls, generate: async (args) => (calls.push(args), reply(args)) };
}

function setup({ gemini = fakeGemini(), abuseTimeoutMs, seed = [] } = {}) {
  const users = new Map([
    ['fan1', { id: 'fan1', role: 'fan', displayName: 'Asha' }],
    ['fan2', { id: 'fan2', role: 'fan', displayName: 'Ravi' }],
    ['admin1', { id: 'admin1', role: 'admin', displayName: 'Boss' }],
  ]);
  const rows = [...seed];
  const chats = {
    create: async (d) => {
      const row = { _id: `m${rows.length}`, ...d };
      rows.push(row);
      return row;
    },
    recent: async (matchId, limit) =>
      rows
        .filter((r) => r.matchId === matchId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .reverse(),
  };
  const broadcasts = [];
  const service = createChatService({
    chats,
    users: { findById: async (id) => users.get(id) ?? null },
    gemini,
    abuseTimeoutMs,
    broadcastMessage: (matchId, msg) => broadcasts.push({ matchId, msg, at: Date.now() }),
  });
  const app = createApp({
    webDist: '.',
    apiRouters: [
      chatRouter({
        chat: service,
        users: { findById: async (id) => users.get(id) ?? null },
        secret: SECRET,
        isKnownMatch: (id) => id === MATCH,
      }),
    ],
  });
  const post = (text, token = tokenFor('fan1')) => {
    const r = request(app).post(`/api/matches/${MATCH}/chat`);
    return (token ? r.set('Authorization', `Bearer ${token}`) : r).send({ text });
  };
  const list = () => request(app).get(`/api/matches/${MATCH}/chat`);
  return { post, list, rows, broadcasts, gemini };
}

describe('C1 store and broadcast', () => {
  it('C1 a posted message is stored, returned with 201 and broadcast as a chat message within 1 s', async () => {
    const { post, rows, broadcasts } = setup();
    const start = Date.now();
    const res = await post('  What a shot!  ');
    expect(res.status).toBe(201);
    expect(res.body.message).toMatchObject({ userId: 'fan1', displayName: 'Asha', text: 'What a shot!' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ matchId: MATCH, userId: 'fan1', text: 'What a shot!' });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].matchId).toBe(MATCH);
    expect(broadcasts[0].msg).toMatchObject({ type: 'chat', text: 'What a shot!', displayName: 'Asha' });
    expect(broadcasts[0].at - start).toBeLessThan(1000);
  });
});

describe('C2 validation lengths', () => {
  it('C2 rejects empty, whitespace-only and 201-character text with 400 VALIDATION and stores nothing', async () => {
    const { post, rows, broadcasts } = setup();
    for (const text of ['', '   ', 'x'.repeat(201)]) {
      const res = await post(text);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    }
    expect(rows).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });

  it('C2 accepts 1 and 200 characters, and trims before counting', async () => {
    const { post } = setup();
    expect((await post('a')).status).toBe(201);
    expect((await post('x'.repeat(200))).status).toBe(201);
    expect((await post(`  ${'y'.repeat(200)}  `)).status).toBe(201);
  });
});

describe('C3 rate limit and Guest', () => {
  it('C3 the 6th message within 10 s gets 429 RATE_LIMITED with Retry-After and is not stored', async () => {
    const { post, rows } = setup();
    for (let i = 0; i < 5; i++) expect((await post(`message ${i}`)).status).toBe(201);
    const res = await post('message 5');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    const retry = Number(res.headers['retry-after']);
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(10);
    expect(rows).toHaveLength(5);
    // The limit is per user: another fan is unaffected.
    expect((await post('hello', tokenFor('fan2'))).status).toBe(201);
  });

  it('C3 a Guest (no token) gets 401 and nothing is stored, broadcast or sent to Gemini', async () => {
    const { post, rows, broadcasts, gemini } = setup();
    const res = await post('hello', null);
    expect(res.status).toBe(401);
    expect(rows).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
    expect(gemini.calls).toHaveLength(0);
  });
});

describe('C3 Admin may chat', () => {
  it('C3 an Admin token gets 201 and the message is stored', async () => {
    const { post, rows } = setup();
    const res = await post('hello from the admin', tokenFor('admin1'));
    expect(res.status).toBe(201);
    expect(rows).toHaveLength(1);
  });
});

describe('C4 local blocklist', () => {
  it('C4 a blocklist hit, including obfuscated text, gets 422 ABUSE without calling Gemini', async () => {
    const { post, rows, broadcasts, gemini } = setup();
    for (const text of ['you shit', 'what a sh1t shot', 'fuuuuck this', 'SHÍT']) {
      const res = await post(text);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('ABUSE');
    }
    expect(gemini.calls).toHaveLength(0);
    expect(rows).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });
});

describe('C5 Gemini abuse verdict and cache', () => {
  it('C5 a Gemini abusive verdict gets 422 ABUSE and the message is not stored', async () => {
    const gemini = fakeGemini(() => ({ ok: true, text: '{"abusive": true}' }));
    const { post, rows, broadcasts } = setup({ gemini });
    const res = await post('you clown of a captain');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ABUSE');
    expect(gemini.calls).toHaveLength(1);
    expect(gemini.calls[0].purpose).toBe('chat-abuse');
    expect(rows).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });

  it('C5 a second message with the same normalised text reuses the cached verdict without calling Gemini', async () => {
    const gemini = fakeGemini(() => ({ ok: true, text: '{"abusive": true}' }));
    const { post } = setup({ gemini });
    expect((await post('Total CLOWN')).status).toBe(422);
    expect(gemini.calls).toHaveLength(1);
    expect((await post('total clown')).status).toBe(422);
    expect((await post('TOTAL clown')).status).toBe(422);
    expect(gemini.calls).toHaveLength(1);
  });

  it('C5 a clean verdict is cached too: the repeat is accepted with one Gemini call', async () => {
    const gemini = fakeGemini();
    const { post, rows } = setup({ gemini });
    expect((await post('Great over')).status).toBe(201);
    expect((await post('great over', tokenFor('fan2'))).status).toBe(201);
    expect(gemini.calls).toHaveLength(1);
    expect(rows).toHaveLength(2);
  });
});

describe('C6 Gemini failure falls back to the local result', () => {
  it('C6 a Gemini timeout is accepted, and the next identical message calls Gemini again (not cached)', async () => {
    const gemini = fakeGemini(() => new Promise(() => {})); // never settles
    const { post, rows } = setup({ gemini, abuseTimeoutMs: 40 });
    const started = Date.now();
    const first = await post('slow check');
    expect(first.status).toBe(201);
    expect(Date.now() - started).toBeLessThan(1500);
    expect((await post('slow check')).status).toBe(201);
    expect(gemini.calls).toHaveLength(2);
    expect(rows).toHaveLength(2);
  });

  it('C6 a Gemini error result or a thrown error is accepted and not cached; the local blocklist still applies', async () => {
    let mode = 'fail';
    const gemini = fakeGemini(() => {
      if (mode === 'throw') throw new Error('boom');
      return mode === 'fail' ? { ok: false, reason: 'HTTP_500' } : { ok: true, text: '{"abusive": false}' };
    });
    const { post } = setup({ gemini });
    expect((await post('same text')).status).toBe(201);
    mode = 'throw';
    expect((await post('same text')).status).toBe(201);
    mode = 'ok';
    expect((await post('same text')).status).toBe(201);
    expect((await post('same text')).status).toBe(201); // now cached
    expect(gemini.calls).toHaveLength(3);
    expect((await post('what a bastard', tokenFor('fan2'))).status).toBe(422);
  });
});

describe('C7 recent chat query', () => {
  it('C7 GET returns the 50 newest messages in ascending creation order with public fields only', async () => {
    const base = Date.UTC(2025, 0, 1);
    const seed = Array.from({ length: 60 }, (_, i) => ({
      _id: `s${String(i).padStart(2, '0')}`,
      matchId: MATCH,
      userId: 'fan1',
      displayName: 'Asha',
      text: `msg ${i}`,
      createdAt: new Date(base + i * 1000),
    }));
    seed.push({ _id: 'other', matchId: 'other', userId: 'fan1', displayName: 'Asha', text: 'elsewhere', createdAt: new Date(base + 99_000) });
    const { list } = setup({ seed });
    const res = await list();
    expect(res.status).toBe(200);
    const texts = res.body.messages.map((m) => m.text);
    expect(texts).toHaveLength(50);
    expect(texts[0]).toBe('msg 10');
    expect(texts[49]).toBe('msg 59');
    const times = res.body.messages.map((m) => m.createdAt);
    expect([...times].sort()).toEqual(times);
    expect(Object.keys(res.body.messages[0]).sort()).toEqual(['createdAt', 'displayName', 'id', 'text']);
  });

  it('C7 GET returns an empty list for a match with no messages', async () => {
    const res = await setup().list();
    expect(res.status).toBe(200);
    expect(res.body.messages).toEqual([]);
  });
});
