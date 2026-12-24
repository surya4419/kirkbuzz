// Feature: krikbuzz-live, Property 29: Commentary fallback and source labelling
// **Validates: Requirements 12.1, 12.2, 12.6, 12.7, 12.9**
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { selectLine, loadLibrary, libraryKey } from '../../server/src/ai/commentary.js';
import { validateLine } from '../../server/src/ai/validator.js';
import { createCommentaryFor, defaultPlayerNames } from '../../server/src/index.js';
import { buildBallMessage } from '../../server/src/ws/messages.js';
import { arbGeminiBatch } from './geminiGenerators.js';

const SOURCES = ['gemini', 'library', 'template'];
const library = loadLibrary();
const names = defaultPlayerNames();
const squadNames = [...names.values()];
const libKeys = Object.keys(library);

const BY_KIND = {
  dot: { runs: 0 }, single: { runs: 1 }, two: { runs: 2 }, three: { runs: 3 }, four: { runs: 4 },
  six: { runs: 6 }, wide: { extraType: 'wide', runs: 0 }, noball: { extraType: 'noball', runs: 0 },
  bye: { extraType: 'bye', runs: 1 },
};
const ballFromKey = (key) => {
  const [batter, bowler, kind] = key.split(':');
  return { batter, bowler, ...(kind in BY_KIND ? BY_KIND[kind] : { wicket: true, dismissal: kind }) };
};

const arbBall = fc.oneof(
  fc.constantFrom(...libKeys).map(ballFromKey), // library hit
  fc
    .record({
      b: fc.integer({ min: 1, max: 11 }),
      w: fc.integer({ min: 1, max: 11 }),
      kind: fc.constantFrom(...Object.keys(BY_KIND), 'bowled', 'caught', 'lbw'),
    })
    .map(({ b, w, kind }) => ballFromKey(`f${b}:c${w}:${kind}`)),
  fc.constantFrom('x1:y1:dot', 'zz:qq:six', 'x2:y2:wide').map(ballFromKey), // unknown ids: library miss
);

const seedRng = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// Only validated lines reach the pending map in production (Req 12.2); the fake keeps those.
const validated = (batch) => new Map([...batch].filter(([, l]) => validateLine(l, { squadNames }).ok));

describe('Property 29: Commentary fallback and source labelling', () => {
  it('Property 29: selectLine prefers gemini, then library, then template; text never empty', async () => {
    await fc.assert(
      fc.property(arbBall, arbGeminiBatch(), fc.integer({ min: 1, max: 12 }), fc.integer(), (ball, batch, seq, seed) => {
        const pending = validated(batch);
        const b = { ...ball, seq };
        const r = selectLine({ ball: b, library, pendingLines: pending, templates: names, rng: seedRng(seed) });
        expect(SOURCES).toContain(r.source);
        expect(r.text.trim()).not.toBe('');
        if (pending.has(seq)) {
          expect(r).toEqual({ text: pending.get(seq), source: 'gemini' });
        } else if ((library[libraryKey(b)] ?? []).length > 0) {
          expect(r.source).toBe('library');
          expect(library[libraryKey(b)]).toContain(r.text);
        } else {
          expect(r.source).toBe('template');
        }
        if (r.source !== 'gemini') expect(validateLine(r.text, { squadNames })).toEqual({ ok: true });
      }),
      { numRuns: 200 },
    );
  });

  it('Property 29: a library miss with no pending line always yields a template line', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...Object.keys(BY_KIND)), fc.integer(), (kind, seed) => {
        const ball = { ...ballFromKey(`nobody:nowhere:${kind}`), seq: 1 };
        const r = selectLine({ ball, library, pendingLines: new Map(), templates: names, rng: seedRng(seed) });
        expect(r.source).toBe('template');
        expect(r.text.trim()).not.toBe('');
      }),
      { numRuns: 50 },
    );
  });

  it('Property 29: createCommentaryFor consumes a pending line once and labels messages correctly', async () => {
    await fc.assert(
      fc.property(arbBall, arbGeminiBatch(), fc.integer({ min: 1, max: 12 }), fc.integer(), (ball, batch, seq, seed) => {
        const pending = validated(batch);
        const expected = pending.get(seq);
        const cf = createCommentaryFor({ library, pendingLines: pending, names, rng: seedRng(seed) });
        const first = cf(ball, seq);
        expect(SOURCES).toContain(first.source);
        expect(first.text.trim()).not.toBe('');
        if (expected !== undefined) {
          expect(first).toEqual({ text: expected, source: 'gemini' });
          expect(pending.has(seq)).toBe(false); // consumed
          expect(cf(ball, seq).source).not.toBe('gemini'); // not reused
        } else {
          expect(first.source).not.toBe('gemini');
          expect(validateLine(first.text, { squadNames })).toEqual({ ok: true });
        }
        const msg = buildBallMessage({ ...ball, seq, commentary: first.text, commentarySource: first.source });
        expect(msg.commentarySource).toBe(first.source === 'template' ? 'template' : 'ai'); // contract value
        expect(msg.commentary).toBe(first.text);
      }),
      { numRuns: 200 },
    );
  });
});
