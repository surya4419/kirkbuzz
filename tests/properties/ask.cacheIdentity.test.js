import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createAskService } from '../../server/src/services/ask.js';
import { createLru } from '../../server/src/lib/lru.js';
import { createSlidingLimiter } from '../../server/src/lib/limiter.js';

const ROWS = [
  { matchId: 'm1', cycle: 1, seq: 1, innings: 1, over: 0, ball: 1, runs: 4, batter: 'p1', bowler: 'p9', score: { runs: 4, wickets: 0 } },
  { matchId: 'm1', cycle: 1, seq: 2, innings: 1, over: 0, ball: 2, runs: 1, batter: 'p2', bowler: 'p9', score: { runs: 5, wickets: 0 } },
];
const SQUAD = [
  { _id: 'p1', name: 'Alpha One' },
  { _id: 'p2', name: 'Beta Two' },
  { _id: 'p9', name: 'Gamma Nine' },
];

function setup({ geminiOk = true, limit = 1000, seq = 5 } = {}) {
  const counts = { find: 0, gemini: 0, get: 0, set: 0 };
  const state = { seq };
  const source = {
    find() {
      counts.find++;
      const chain = { sort: () => chain, limit: () => chain, lean: async () => ROWS.map((r) => ({ ...r })) };
      return chain;
    },
  };
  const gemini = {
    async generate() {
      counts.gemini++;
      return geminiOk ? { ok: true, text: '{"intent":"NONE","params":{}}' } : { ok: false, reason: 'ERROR' };
    },
  };
  const lru = createLru(500);
  const cache = {
    get: (k) => (counts.get++, lru.get(k)),
    set: (k, v) => (counts.set++, lru.set(k, v)),
    get size() { return lru.size; },
  };
  const limiter = createSlidingLimiter({ limit, windowMs: 60_000, clock: { now: () => 0 } });
  const svc = createAskService({
    source,
    players: { listForMatch: async () => SQUAD },
    gemini,
    lastSeq: () => state.seq,
    limiter,
    cache,
  });
  return { svc, counts, state, lru };
}

const ASK = (question, userId = 'u1') => ({ userId, matchId: 'm1', question });

const ACCENTS = { o: ['o', 'ó', 'ô', 'Ö'], e: ['e', 'é', 'ë'], a: ['a', 'á', 'à'], i: ['i', 'í'], u: ['u', 'ú'] };
// Variation of a base phrase that normalises identically (case, spacing, accents, trailing punctuation).
const variant = (base) =>
  fc
    .tuple(
      fc.array(fc.nat(3), { minLength: base.length, maxLength: base.length }),
      fc.array(fc.boolean(), { minLength: base.length, maxLength: base.length }),
      fc.constantFrom('', '?', ' ?', '!'),
      fc.constantFrom('', ' ', '  ', '\t'),
      fc.constantFrom('', ' ', '\n'),
    )
    .map(([picks, upper, punct, lead, gap]) => {
      let out = '';
      [...base].forEach((ch, i) => {
        if (ch === ' ') return void (out += ' ' + gap);
        const opts = ACCENTS[ch];
        let c = opts ? opts[picks[i] % opts.length] : ch;
        out += upper[i] ? c.toUpperCase() : c;
      });
      return lead + out + punct;
    });

const RULE_PHRASES = ['top scorer', 'best bowler', 'last over', 'how many sixes', 'run rate', 'extras'];
const GEMINI_PHRASES = ['tell me a story', 'what colour is the pitch', 'banana smoothie recipe'];

describe('Property 32: Ask cache returns identical answers', () => {
  it('same normalised question at same lastSeq returns a deep-equal response with no extra Gemini call or query (Req 13.13)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...RULE_PHRASES, ...GEMINI_PHRASES).chain((b) => fc.tuple(variant(b), variant(b))),
        async ([q1, q2]) => {
          const { svc, counts } = setup();
          const first = await svc.ask(ASK(q1));
          const after = { ...counts };
          const second = await svc.ask(ASK(q2));
          expect(second).toEqual(first);
          expect(counts.find).toBe(after.find);
          expect(counts.gemini).toBe(after.gemini);
          expect(counts.set).toBe(after.set);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('a new lastSeq or a different question misses the cache', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...RULE_PHRASES),
        fc.constantFrom(...RULE_PHRASES),
        fc.integer({ min: 6, max: 1000 }),
        async (a, b, newSeq) => {
          const { svc, counts, state } = setup();
          await svc.ask(ASK(a));
          const f1 = counts.find;
          state.seq = newSeq;
          await svc.ask(ASK(a));
          expect(counts.find).toBe(f1 + 1);
          if (a !== b) {
            const f2 = counts.find;
            await svc.ask(ASK(b));
            expect(counts.find).toBe(f2 + 1);
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it('rate-limit rejections neither consult nor populate the cache', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...RULE_PHRASES), fc.constantFrom(...RULE_PHRASES, ...GEMINI_PHRASES), async (a, b) => {
        const { svc, counts, lru } = setup({ limit: 1 });
        await svc.ask(ASK(a));
        const snap = { ...counts, size: lru.size };
        await expect(svc.ask(ASK(b))).rejects.toMatchObject({ code: 'RATE_LIMITED' });
        await expect(svc.ask(ASK(a))).rejects.toMatchObject({ code: 'RATE_LIMITED' });
        expect({ ...counts, size: lru.size }).toEqual(snap);
      }),
      { numRuns: 50 },
    );
  });

  it('Gemini-failure refusals are not cached; the next ask retries Gemini', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...GEMINI_PHRASES), fc.integer({ min: 2, max: 4 }), async (q, n) => {
        const { svc, counts, lru } = setup({ geminiOk: false });
        for (let i = 0; i < n; i++) await svc.ask(ASK(q));
        expect(counts.gemini).toBe(n);
        expect(lru.size).toBe(0);
      }),
      { numRuns: 30 },
    );
  });
});
