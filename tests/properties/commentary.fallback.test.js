// Feature: krikbuzz-live, Property 29: Commentary fallback and source labelling
// **Validates: Requirements 12.1, 12.2, 12.6, 12.7, 12.9**
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { selectLine, loadLibrary, libraryKey } from '../../server/src/ai/commentary.js';
import { validateLine, validLibraryLine } from '../../server/src/ai/validator.js';
import { kindOf } from '../../server/src/ai/templates.js';
import { LIBRARY_IS_AI } from '../../server/src/sim/record.js';
import { createCommentaryFor, defaultPlayerNames } from '../../server/src/index.js';
import { buildBallMessage } from '../../server/src/ws/messages.js';

const SOURCES = ['library', 'template'];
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

describe('Property 29: Default commentary fallback and source labelling', () => {
  it('Property 29: selectLine uses the library, then a template; text never empty and always valid', async () => {
    await fc.assert(
      fc.property(arbBall, fc.integer({ min: 1, max: 12 }), fc.integer(), (ball, seq, seed) => {
        const b = { ...ball, seq };
        const r = selectLine({ ball: b, library, templates: names, rng: seedRng(seed) });
        expect(SOURCES).toContain(r.source);
        expect(r.text.trim()).not.toBe('');
        if ((library[libraryKey(b)] ?? []).length > 0) {
          expect(r.source).toBe('library');
          expect(library[libraryKey(b)]).toContain(r.text);
        } else {
          expect(r.source).toBe('template');
        }
        if (r.source === 'library') {
          // Library lines are checked per key: only that ball's two names, the outcome's own number word.
          expect(validLibraryLine(r.text, { kind: kindOf(b), batter: names.get(b.batter), bowler: names.get(b.bowler) })).toBe(true);
        } else {
          expect(validateLine(r.text, { squadNames })).toEqual({ ok: true });
        }
      }),
      { numRuns: 200 },
    );
  });

  it('Property 29: a library miss always yields a template line', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...Object.keys(BY_KIND)), fc.integer(), (kind, seed) => {
        const ball = { ...ballFromKey(`nobody:nowhere:${kind}`), seq: 1 };
        const r = selectLine({ ball, library, templates: names, rng: seedRng(seed) });
        expect(r.source).toBe('template');
        expect(r.text.trim()).not.toBe('');
      }),
      { numRuns: 50 },
    );
  });

  it('Property 29: library lines are labelled "ai" on the wire (model-written), template lines "template"', async () => {
    await fc.assert(
      fc.property(arbBall, fc.integer({ min: 1, max: 12 }), fc.integer(), (ball, seq, seed) => {
        const cf = createCommentaryFor({ library, names, rng: seedRng(seed) });
        const first = cf(ball, seq);
        expect(['library', 'template']).toContain(first.source);
        const msg = buildBallMessage({ ...ball, seq, commentary: first.text, commentarySource: first.source });
        expect(msg.commentarySource).toBe(first.source === 'library' && LIBRARY_IS_AI ? 'ai' : 'template');
        expect(msg.commentary).toBe(first.text);
      }),
      { numRuns: 200 },
    );
  });
});
