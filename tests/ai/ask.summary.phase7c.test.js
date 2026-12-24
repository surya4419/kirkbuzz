/**
 * Ask and summary tests, Phase 7c (task 19.8). Requirements 13.1, 13.2, 13.7, 13.8, 13.10 to 13.12, 13.14,
 * 14.5, 14.6, 19.3.
 *
 * I-ID mapping (same sheet as tests/ai/commentary.phase7a.test.js):
 *   I7  ask pipeline: I7a order cache -> matcher -> Gemini, I7b refusal lists every Intent, I7c forecast refusal,
 *       I7d no-data answer is ungrounded (plus: an Intent whose query found nothing is ungrounded)
 *   I8  ask guards: I8a Guest 401 touches nothing, I8b 6th question in 60 s gets 429 and is not counted
 *   I9  ask Gemini failure / timeout / BUDGET falls back to the matcher result
 *   I10 summary: I10a validation failure uses the template within 2 s, I10b unavailable publishes nothing,
 *       I10c no Gemini call while nobody watches (plus: no raw id used as a player name)
 *
 * Real: ask service, router, matcher, limiter, LRU, Gemini client and budget (I9), summary service.
 * Fakes: ball source, squad lookup, Gemini transport, clock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const events = vi.hoisted(() => []);
vi.mock('../../server/src/ai/ask/matcher.js', async (importOriginal) => {
  const m = await importOriginal();
  return {
    ...m,
    matchQuestion: (...args) => {
      events.push('matcher');
      return m.matchQuestion(...args);
    },
  };
});

import { createApp } from '../../server/src/app.js';
import { askRouter } from '../../server/src/routes/ask.js';
import { createAskService } from '../../server/src/services/ask.js';
import { createLru } from '../../server/src/lib/lru.js';
import { createSlidingLimiter } from '../../server/src/lib/limiter.js';
import { INTENT_NAMES } from '../../server/src/ai/ask/intents.js';
import { INTENT_LABELS } from '../../server/src/ai/ask/answer.js';
import { createGeminiClient } from '../../server/src/ai/geminiClient.js';
import { createBudget } from '../../server/src/ai/budget.js';
import {
  createSummaryService,
  buildInningsData,
  buildTemplateSummary,
  validateSummary,
  SUMMARY_UNAVAILABLE,
} from '../../server/src/ai/summary.js';

const MATCH = 'm1';
const SECRET = 'test-secret-phase7c';
const token = jwt.sign({ sub: 'fan1' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const adminToken = jwt.sign({ sub: 'admin1' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

const ROWS = [
  { matchId: MATCH, cycle: 1, seq: 1, innings: 1, over: 1, ball: 1, legal: true, runs: 4, batterId: 'p1', bowlerId: 'p9', score: { runs: 4, wickets: 0, overs: '0.1', runRate: 24 } },
  { matchId: MATCH, cycle: 1, seq: 2, innings: 1, over: 1, ball: 2, legal: true, runs: 1, batterId: 'p2', bowlerId: 'p9', score: { runs: 5, wickets: 0, overs: '0.2', runRate: 15 } },
];
const SQUAD = [
  { _id: 'p1', name: 'Alpha One' },
  { _id: 'p2', name: 'Beta Two' },
  { _id: 'p9', name: 'Gamma Nine' },
];
const GEMINI_NONE = '{"intent":"NONE","params":{}}';

function setup({ rows = ROWS, gemini, limit = 1000, timeoutMs } = {}) {
  const counts = { find: 0, gemini: 0, cacheGet: 0, cacheSet: 0, limiter: 0, squad: 0 };
  const source = {
    find() {
      counts.find++;
      events.push('query');
      const chain = { sort: () => chain, limit: () => chain, lean: async () => rows.map((r) => ({ ...r })) };
      return chain;
    },
  };
  const geminiImpl = gemini ?? {
    async generate() {
      return { ok: true, text: GEMINI_NONE };
    },
  };
  const spyGemini = {
    async generate(req) {
      counts.gemini++;
      events.push('gemini');
      return geminiImpl.generate(req);
    },
  };
  const lru = createLru(500);
  const cache = {
    get: (k) => (counts.cacheGet++, events.push('cache'), lru.get(k)),
    set: (k, v) => (counts.cacheSet++, lru.set(k, v)),
  };
  const inner = createSlidingLimiter({ limit, windowMs: 60_000, clock: { now: () => 0 } });
  const limiter = { check: (k) => (counts.limiter++, inner.check(k)) };
  const svc = createAskService({
    source,
    players: { listForMatch: async () => (counts.squad++, SQUAD) },
    gemini: spyGemini,
    lastSeq: () => 2,
    limiter,
    cache,
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  const app = createApp({
    webDist: '.',
    apiRouters: [
      askRouter({
        ask: svc,
        users: { findById: async (id) => (id === 'fan1' ? { id, role: 'fan' } : id === 'admin1' ? { id, role: 'admin' } : null) },
        secret: SECRET,
        isKnownMatch: (id) => id === MATCH,
      }),
    ],
  });
  const post = (question, auth = true) => {
    const r = request(app).post(`/api/matches/${MATCH}/ask`);
    return (auth ? r.set('Authorization', `Bearer ${token}`) : r).send({ question });
  };
  return { svc, counts, post };
}

const ask = (svc, question) => svc.ask({ userId: 'u1', matchId: MATCH, question });

beforeEach(() => {
  events.length = 0;
});

describe('I7 ask pipeline', () => {
  it('I7a the cache is consulted before the matcher, and the matcher before Gemini', async () => {
    const { svc } = setup();
    await ask(svc, 'tell me a story');
    expect(events).toEqual(['cache', 'matcher', 'gemini']);
  });

  it('I7a Gemini classifies a new question first; NONE falls back to the matcher; a repeat uses the cache', async () => {
    const { svc, counts } = setup(); // the fake Gemini answers NONE
    const res = await ask(svc, 'top scorer');
    expect(events).toEqual(['cache', 'matcher', 'gemini', 'query']);
    expect(counts.gemini).toBe(1);
    expect(res.grounded).toBe(true); // the matcher's TOP_SCORER answered it

    events.length = 0;
    await ask(svc, 'Top  scorer?');
    expect(events).toEqual(['cache']);
    expect(counts.gemini).toBe(1);
  });

  it('I7a a valid Gemini intent is used, with the player resolved from the squads', async () => {
    const { svc, counts } = setup({
      gemini: { generate: async () => ({ ok: true, text: '{"intent":"PLAYER_RUNS","params":{"playerName":"Alpha One"}}' }) },
    });
    const res = await ask(svc, 'how is the opener doing');
    expect(counts.gemini).toBe(1);
    expect(res.answer).toMatch(/^Alpha One has scored/);
    expect(res.grounded).toBe(true);
  });

  it('I5 a player who is not in either squad gets "not playing in this match"', async () => {
    const { svc, counts } = setup({
      gemini: { generate: async () => ({ ok: true, text: '{"intent":"PLAYER_RUNS","params":{"playerName":"Sachin Tendulkar"}}' }) },
    });
    const res = await ask(svc, 'How many runs has Sachin Tendulkar scored?');
    expect(res.answer).toMatch(/^Sachin Tendulkar is not playing in this match\./);
    expect(res.grounded).toBe(false);
    expect(counts.find).toBe(0);
  });

  it('I7b the refusal for an unmatched question lists every Intent by its readable label, ungrounded, no evidence', async () => {
    const { svc, counts } = setup();
    const res = await ask(svc, 'tell me a story');
    for (const name of INTENT_NAMES) expect(res.answer).toContain(INTENT_LABELS[name]);
    expect(res.grounded).toBe(false);
    expect(res.evidence).toEqual([]);
    expect(counts.find).toBe(0);
  });

  it('I7 an Admin token may ask and gets 200 with an answer', async () => {
    const { post } = setup();
    const res = await post('what is the current score').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(typeof res.body.answer).toBe('string');
  });

  it('I7c a forecast question is refused as outside current-match data, with no Gemini call or query', async () => {
    const { svc, counts } = setup();
    const res = await ask(svc, 'Who will win this match?');
    expect(res.answer).toMatch(/only data from the current match/i);
    expect(res.grounded).toBe(false);
    expect(res.evidence).toEqual([]);
    expect(counts.gemini).toBe(0);
    expect(counts.find).toBe(0);
  });

  it('I7d with no ball bowled the answer says there is no match data and is not grounded', async () => {
    const { svc } = setup({ rows: [] });
    const res = await ask(svc, 'top scorer');
    expect(res.answer).toMatch(/no match data yet/i);
    expect(res.grounded).toBe(false);
    expect(res.evidence).toEqual([]);
  });

  it('I7d an Intent whose query found nothing ("no wicket yet") is ungrounded with empty evidence', async () => {
    const { svc } = setup();
    const res = await ask(svc, 'last wicket');
    expect(res.answer).toBe('No wicket has fallen yet.');
    expect(res.grounded).toBe(false);
    expect(res.evidence).toEqual([]);
  });

  it('I7d an Intent answered from stored balls stays grounded with its evidence', async () => {
    const { svc } = setup();
    const res = await ask(svc, 'what is the score');
    expect(res.grounded).toBe(true);
    expect(res.evidence).toEqual([2]);
  });
});

describe('I8 ask guards', () => {
  it('I8a a Guest gets 401 UNAUTHORIZED and nothing is touched', async () => {
    const { post, counts } = setup();
    const res = await post('top scorer', false);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(counts).toEqual({ find: 0, gemini: 0, cacheGet: 0, cacheSet: 0, limiter: 0, squad: 0 });
    expect(events).toEqual([]);
  });

  it('I8b the 6th question within 60 s gets 429 RATE_LIMITED with Retry-After and is not counted', async () => {
    const { post, counts } = setup({ limit: 5 });
    for (let i = 0; i < 5; i++) {
      const ok = await post(`tell me a story ${i}`);
      expect(ok.status).toBe(200);
    }
    const before = { ...counts };
    const res = await post('tell me another story');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(counts.gemini).toBe(before.gemini);
    expect(counts.cacheGet).toBe(before.cacheGet);
    expect(counts.cacheSet).toBe(before.cacheSet);
    expect(counts.find).toBe(before.find);
  });
});

describe('I9 ask Gemini failure falls back to the matcher result', () => {
  const expectMatcherRefusal = (res, counts) => {
    expect(res.grounded).toBe(false);
    expect(res.evidence).toEqual([]);
    for (const name of INTENT_NAMES) expect(res.answer).toContain(INTENT_LABELS[name]);
    expect(counts.find).toBe(0);
  };

  it('I9 a failed Gemini call gives the refusal when the matcher has no Intent', async () => {
    const { svc, counts } = setup({ gemini: { generate: async () => ({ ok: false, reason: 'ERROR' }) } });
    expectMatcherRefusal(await ask(svc, 'tell me a story'), counts);
    expect(counts.gemini).toBe(1);
  });

  it('I9 a Gemini call that never answers times out and gives the refusal', async () => {
    const { svc, counts } = setup({ gemini: { generate: () => new Promise(() => {}) }, timeoutMs: 30 });
    expectMatcherRefusal(await ask(svc, 'tell me a story'), counts);
  });

  it('I9 an exhausted AI budget makes no transport call and gives the refusal', async () => {
    const transport = vi.fn(async () => GEMINI_NONE);
    const budget = createBudget({ cap: 0, store: { get: async () => 0, inc: async () => {} } });
    const client = createGeminiClient({ getConfig: () => ({ GEMINI_API_KEY: 'k' }), transport, budget, log: () => {} });
    const { svc, counts } = setup({ gemini: client });
    expectMatcherRefusal(await ask(svc, 'tell me a story'), counts);
    expect(transport).not.toHaveBeenCalled();
  });

  it('I9 when Gemini is down a question the matcher understands is still answered from data', async () => {
    const { svc, counts } = setup({ gemini: { generate: async () => ({ ok: false, reason: 'ERROR' }) } });
    const res = await ask(svc, 'top scorer');
    expect(res.grounded).toBe(true);
    expect(counts.gemini).toBe(1); // tried first, failed, the matcher answered
  });
});

// ---------- Summary ----------

const ball = (seq, extra = {}) => ({
  cycle: 1, innings: 1, seq, over: 0, ball: seq, legal: true, runs: 1, extras: 0, totalRuns: 1,
  batter: 'bat17', bowler: 'bowl23', score: { runs: seq, wickets: 0, overs: `0.${seq}` }, ...extra,
});
const BALLS = [ball(1), ball(2), ball(3)];
const NAMES = new Map([['bat17', 'Asha'], ['bowl23', 'Vikram']]);

function summaryRig({ balls = BALLS, reply, watching = true, lastBalls, names = NAMES } = {}) {
  const calls = [];
  const published = [];
  const errors = [];
  const svc = createSummaryService({
    store: { lastBalls: lastBalls ?? (async () => balls) },
    gemini: {
      async generate(req) {
        calls.push(req);
        return reply;
      },
    },
    presence: { someoneWatching: () => watching },
    broadcastMessage: (_id, msg) => published.push(msg),
    names,
    onError: (e) => errors.push(e),
  });
  return { svc, calls, published, errors };
}

describe('I10 innings summary', () => {
  it('I10a a Gemini summary that fails validation is replaced by the template within 2 s', async () => {
    const data = buildInningsData(BALLS, { cycle: 1, innings: 1, names: NAMES });
    const bad = ['Finished on 999/0', 'Top score 3 off 3', '0 extras and 0 boundaries'].join('\n');
    const { svc, published, calls } = summaryRig({ reply: { ok: true, text: bad } });
    const t0 = Date.now();
    const res = await svc.handleInningsEnd({ matchId: MATCH, cycle: 1, innings: 1 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(calls).toHaveLength(1);
    expect(res.ok).toBe(true);
    expect(published).toHaveLength(1);
    expect(published[0].source).toBe('template');
    expect(published[0].highlights).toEqual(buildTemplateSummary(data).highlights);
    expect(published[0].highlights).toHaveLength(3);
    expect(validateSummary(published[0], data)).toBe(true);
  });

  it.each([
    ['missing balls', async () => []],
    ['unreadable balls', async () => [{ cycle: 1, innings: 1, seq: 1, batter: 'x', bowler: 'y', score: null }]],
    ['store error', async () => { throw new Error('db down'); }],
  ])('I10b %s: an unavailable error is returned and nothing is published', async (_label, lastBalls) => {
    const { svc, published, calls } = summaryRig({ lastBalls, reply: { ok: true, text: 'a\nb\nc' } });
    const res = await svc.handleInningsEnd({ matchId: MATCH, cycle: 1, innings: 1 });
    expect(res).toEqual({ ok: false, error: SUMMARY_UNAVAILABLE });
    expect(published).toEqual([]);
    expect(svc.latest(MATCH)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('I10c no Gemini call while nobody watches; the template is still published', async () => {
    const { svc, published, calls } = summaryRig({ watching: false, reply: { ok: true, text: 'a\nb\nc' } });
    await svc.handleInningsEnd({ matchId: MATCH, cycle: 1, innings: 1 });
    expect(calls).toHaveLength(0);
    expect(published).toHaveLength(1);
    expect(published[0].source).toBe('template');
  });

  it('a missing player name is published as a neutral label, never as a raw id with digits', async () => {
    const { svc, published } = summaryRig({ watching: false, names: new Map(), reply: null });
    await svc.handleInningsEnd({ matchId: MATCH, cycle: 1, innings: 1 });
    const text = published[0].highlights.join(' ');
    expect(text).not.toMatch(/bat17|bowl23/);
    expect(text).toContain('A batter top-scored with 3 off 3 balls');
    expect(text).toContain('a bowler took');
    const data = buildInningsData(BALLS, { cycle: 1, innings: 1 });
    expect(data.topScorer.name).toBe('a batter');
    expect(data.bestBowler.name).toBe('a bowler');
    expect(validateSummary(published[0], data)).toBe(true);
  });
});
