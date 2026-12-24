import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { normalise } from '../../server/src/ai/normalise.js';
import { moderate } from '../../server/src/ai/moderation.js';

const blocklist = JSON.parse(
  readFileSync(new URL('../../server/src/ai/blocklist.json', import.meta.url), 'utf8'),
);
const allTerms = Object.values(blocklist).flat();
const termArb = fc.constantFrom(...allTerms);

const REVERSE = { a: '@', o: '0', s: '$', i: '1', e: '3', t: '7' };
const ACCENTS = ['\u0301', '\u0300', '\u0302', '\u0308', '\u0303'];
const isLatinLetter = (ch) => /[a-z]/i.test(ch);

// Obfuscation plan: per-character choices, applied to Latin letters only
// (accents/substitutions); repetition applies to every character.
const planArb = (len) =>
  fc.array(
    fc.record({
      upper: fc.boolean(),
      subst: fc.boolean(),
      accent: fc.option(fc.constantFrom(...ACCENTS), { nil: null }),
      repeat: fc.integer({ min: 1, max: 5 }),
    }),
    { minLength: len, maxLength: len },
  );

function obfuscate(term, plan, { caseChange, accents, subst, repeat }) {
  let out = '';
  let i = 0;
  for (const ch of term) {
    const p = plan[i++];
    let c = ch;
    if (isLatinLetter(ch)) {
      if (subst && p.subst && REVERSE[ch.toLowerCase()]) c = REVERSE[ch.toLowerCase()];
      else if (caseChange && p.upper) c = ch.toUpperCase();
    }
    let piece = repeat ? c.repeat(p.repeat) : c;
    if (accents && p.accent && isLatinLetter(ch)) piece += p.accent;
    out += piece;
  }
  return out;
}

const safeWords = ['great', 'match', 'today', 'what', 'an', 'over', 'six', 'four', 'runs', 'wicket',
  'bowler', 'team', 'good', 'catch', 'win', 'india', 'super', 'play', 'फिर', 'मैच', 'క్రికెట్', 'బాగుంది'];
const safeTextArb = fc.array(fc.constantFrom(...safeWords), { minLength: 0, maxLength: 8 }).map((w) => w.join(' '));
const surroundArb = fc.string({ maxLength: 12 }).filter((s) => !/[\u0300-\u036f]/.test(s));

describe('moderation normalisation and blocklist matching properties', () => {
  // Feature: krikbuzz-live, Property 24: Moderation normalisation and blocklist matching
  // **Validates: Requirements 11.5, 11.6, 11.7**
  it('Property 24: Moderation normalisation and blocklist matching - normalise is idempotent', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 60 }), (s) => {
        const once = normalise(s);
        expect(normalise(once)).toBe(once);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 24: Moderation normalisation and blocklist matching - lower-cases, strips Latin accents, maps substitutions', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 40 }), fc.constantFrom(...ACCENTS), (s, acc) => {
        expect(normalise(s)).toBe(normalise(s).toLowerCase());
        expect(normalise('A' + acc + 'b')).toBe('ab');
        expect(normalise('é')).toBe('e');
      }),
      { numRuns: 100 },
    );
    expect(normalise('@ 0 $ 1 3 5 7')).toBe('a o s i e s t');
    expect(normalise('ABC')).toBe('abc');
  });

  it('Property 24: Moderation normalisation and blocklist matching - collapses runs of 3+ identical chars to 2', async () => {
    await fc.assert(
      fc.property(fc.constantFrom('b', 'k', 'x', 'ग', 'ల'), fc.integer({ min: 3, max: 12 }), (ch, n) => {
        expect(normalise(ch.repeat(n))).toBe(ch + ch);
      }),
      { numRuns: 100 },
    );
    expect(normalise('ab')).toBe('ab');
    expect(normalise('aab')).toBe('aab');
  });

  it('Property 24: Moderation normalisation and blocklist matching - Devanagari and Telugu are kept intact', async () => {
    const indic = allTerms.filter((t) => /[\u0900-\u097f\u0c00-\u0c7f]/.test(t));
    expect(indic.length).toBeGreaterThan(0);
    await fc.assert(
      fc.property(fc.constantFrom(...indic), (t) => {
        // Collapsing only affects 3+ runs; terms have none, so they must be unchanged.
        expect(normalise(t)).toBe(t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
        expect(normalise(t)).toBe(t);
      }),
    );
  });

  it('Property 24: Moderation normalisation and blocklist matching - plain blocklist terms are detected when embedded', async () => {
    await fc.assert(
      fc.property(termArb, surroundArb, surroundArb, (term, pre, post) => {
        expect(moderate(`${pre} ${term} ${post}`).abusive).toBe(true);
        expect(moderate(term).abusive).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it('Property 24: Moderation normalisation and blocklist matching - detected after case, accent, substitution and repetition obfuscation', async () => {
    await fc.assert(
      fc.property(
        termArb.chain((term) => fc.record({ term: fc.constant(term), plan: planArb([...term].length) })),
        fc.record({ caseChange: fc.boolean(), accents: fc.boolean(), subst: fc.boolean(), repeat: fc.boolean() }),
        surroundArb,
        surroundArb,
        ({ term, plan }, opts, pre, post) => {
          const obf = obfuscate(term, plan, opts);
          expect(moderate(` ${obf} ${post}`).abusive).toBe(true);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('Property 24: Moderation normalisation and blocklist matching - clean text from safe words is not flagged', async () => {
    await fc.assert(
      fc.property(safeTextArb, (text) => {
        expect(moderate(text).abusive).toBe(false);
      }),
      { numRuns: 200 },
    );
    expect(moderate('').abusive).toBe(false);
  });
});
