import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  buildInningsData,
  buildTemplateSummary,
  extractFigures,
  validateSummary,
  createSummaryService,
  storedFigures,
} from '../../server/src/ai/summary.js';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { arbInitialState, arbOutcome, BATTER_IDS, BOWLER_IDS } from './generators.js';

// Feature: krikbuzz-live, Property 33: Innings summary figures come from stored data
// **Validates: Requirements 14.1, 14.2, 14.3, 14.4**

const CYCLE = 1;
const LETTERS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo'];
// Names carry no digits so every figure in the text is a data figure.
const names = new Map([
  ...BATTER_IDS.map((id, i) => [id, LETTERS[i]]),
  ...BOWLER_IDS.map((id, i) => [id, `Bowler${'ABCDE'[i]}`]),
]);

/** Fold outcomes through the engine and return stored-style ball records (at least one ball). */
function buildBalls(init, outcomes) {
  const balls = [];
  let s = init;
  for (const o of outcomes) {
    if (s.status !== 'live') break;
    const r = applyBall(s, o);
    if (!r.ok) break;
    s = r.state;
    balls.push({ ...r.ball, cycle: CYCLE, seq: balls.length + 1 });
  }
  return { balls, innings: init.innings, state: s };
}

const arbHistory = fc
  .tuple(arbInitialState, fc.array(arbOutcome, { minLength: 1, maxLength: 160 }))
  .map(([init, outs]) => buildBalls(init, outs))
  .filter((h) => h.balls.length > 0);

const dataOf = (h) => buildInningsData(h.balls, { cycle: CYCLE, innings: h.innings, names });

const wrongNumber = (data) => {
  const allowed = storedFigures(data);
  return Math.max(...allowed, 0) + 1;
};

function makeService(h, { reply, watching }) {
  const calls = [];
  const published = [];
  const gemini = {
    async generate(req) {
      calls.push(req);
      return typeof reply === 'function' ? reply(req) : reply;
    },
  };
  const svc = createSummaryService({
    store: { lastBalls: async () => h.balls },
    gemini,
    presence: { someoneWatching: () => watching },
    broadcastMessage: (matchId, msg) => published.push(msg),
    names,
    onError: () => {},
  });
  return { svc, calls, published };
}

describe('Property 33: Innings summary figures come from stored data', () => {
  it('template summary has exactly 3 highlights and every figure is in the stored data', async () => {
    await fc.assert(
      fc.property(arbHistory, (h) => {
        const data = dataOf(h);
        expect(data).not.toBeNull();
        const tpl = buildTemplateSummary(data);
        expect(tpl.highlights).toHaveLength(3);
        const allowed = storedFigures(data);
        for (const f of extractFigures(tpl.highlights.join(' '))) expect(allowed.has(f)).toBe(true);
        expect(validateSummary(tpl, data)).toBe(true);
        // Headline figures match the last stored ball.
        const last = h.balls[h.balls.length - 1];
        expect(data.total).toBe(last.score.runs);
        expect(data.wickets).toBe(last.score.wickets);
      }),
      { numRuns: 150 },
    );
  });

  it('validateSummary rejects any summary containing a figure not in the data', async () => {
    await fc.assert(
      fc.property(arbHistory, fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 5000 }), (h, slot, extra) => {
        const data = dataOf(h);
        const allowed = storedFigures(data);
        let wrong = wrongNumber(data) + extra;
        while (allowed.has(wrong)) wrong += 1;
        const tpl = buildTemplateSummary(data);
        const highlights = [...tpl.highlights];
        highlights[slot] = `${highlights[slot]} Also ${wrong} was mentioned.`;
        expect(validateSummary({ highlights }, data)).toBe(false);
      }),
      { numRuns: 150 },
    );
  });

  it('validateSummary accepts summaries built only from data figures', async () => {
    await fc.assert(
      fc.property(arbHistory, fc.array(fc.nat(), { minLength: 3, maxLength: 3 }), (h, picks) => {
        const data = dataOf(h);
        const figs = [...storedFigures(data)];
        const highlights = picks.map((p, i) => `Line ${figs[p % figs.length]} and ${figs[(p + i) % figs.length]} noted`);
        // "Line" prefix words carry no digits; all numbers come from the data.
        expect(validateSummary({ highlights }, data)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('validateSummary rejects summaries without exactly 3 highlights', async () => {
    await fc.assert(
      fc.property(arbHistory, fc.constantFrom(0, 1, 2, 4), (h, n) => {
        const data = dataOf(h);
        const highlights = Array.from({ length: n }, () => `Total ${data.total}`);
        expect(validateSummary({ highlights }, data)).toBe(false);
      }),
      { numRuns: 50 },
    );
  });

  it('service publishes the Gemini summary only when it validates, else the template', async () => {
    await fc.assert(
      fc.asyncProperty(arbHistory, fc.boolean(), async (h, good) => {
        const data = dataOf(h);
        const goodLines = [
          `Finished on ${data.total}/${data.wickets}`,
          `Top score ${data.topScorer.runs} off ${data.topScorer.balls}`,
          `${data.extras} extras and ${data.boundaries} boundaries`,
        ];
        const badLines = [...goodLines];
        badLines[1] = `Top score ${wrongNumber(data)} off ${data.topScorer.balls}`;
        const text = (good ? goodLines : badLines).join('\n');
        const { svc, calls, published } = makeService(h, { reply: { ok: true, text }, watching: true });
        const res = await svc.handleInningsEnd({ matchId: 'm1', cycle: CYCLE, innings: h.innings });
        expect(res.ok).toBe(true);
        expect(calls).toHaveLength(1);
        expect(published).toHaveLength(1);
        const msg = published[0];
        expect(msg.highlights).toHaveLength(3);
        if (good) {
          expect(msg.source).toBe('gemini');
          expect(msg.highlights).toEqual(goodLines);
        } else {
          expect(msg.source).toBe('template');
          expect(msg.highlights).toEqual(buildTemplateSummary(data).highlights);
        }
        expect(validateSummary(msg, data)).toBe(true);
      }),
      { numRuns: 60 },
    );
  });

  it('falls back to the template when Gemini fails or returns malformed text', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbHistory,
        fc.constantFrom({ ok: false, error: 'TIMEOUT' }, { ok: true, text: 'only one line' }, { ok: true, text: '' }),
        async (h, reply) => {
          const { svc, published } = makeService(h, { reply, watching: true });
          await svc.handleInningsEnd({ matchId: 'm1', cycle: CYCLE, innings: h.innings });
          expect(published[0].source).toBe('template');
          expect(published[0].highlights).toEqual(buildTemplateSummary(dataOf(h)).highlights);
        },
      ),
      { numRuns: 30 },
    );
  });

  it('makes no Gemini call when nobody is watching, and still publishes the template', async () => {
    await fc.assert(
      fc.asyncProperty(arbHistory, fc.constantFrom(false, undefined, null), async (h, watching) => {
        const { svc, calls, published } = makeService(h, {
          reply: { ok: true, text: 'a\nb\nc' },
          watching,
        });
        await svc.handleInningsEnd({ matchId: 'm1', cycle: CYCLE, innings: h.innings });
        expect(calls).toHaveLength(0);
        expect(published).toHaveLength(1);
        expect(published[0].source).toBe('template');
        expect(published[0].highlights).toHaveLength(3);
      }),
      { numRuns: 30 },
    );
  });
});
