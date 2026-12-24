import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { validateLine } from '../../server/src/ai/validator.js';
import { templateLine, TEMPLATE_KINDS } from '../../server/src/ai/templates.js';

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
  'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'hundred', 'thousand',
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'twentieth', 'thirtieth', 'fortieth', 'fiftieth', 'hundredth', 'thousandth',
];
const SAFE_WORDS = [
  'nicely', 'drives', 'through', 'the', 'covers', 'gap', 'defends', 'solidly', 'back', 'tight',
  'good', 'length', 'beaten', 'outside', 'edge', 'quick', 'running', 'fielder', 'deep', 'rope',
  'loose', 'delivery', 'swings', 'hard', 'stands', 'keeper', 'stumps', 'crease', 'line',
];
// Capitalised words that are not names (allow-listed) or at least are in the validator's tolerance.
const ALLOWED_CAPS = ['Wow', 'Oh', 'What', 'Well', 'Now', 'Just', 'Huge', 'Great'];

const nameToken = fc
  .tuple(fc.constantFrom(...'ABCDEFGHJKLMNPQRSTVWXYZ'), fc.stringMatching(/^[a-z]{3,8}$/))
  .map(([h, t]) => h + t)
  .filter((n) => !NUMBER_WORDS.includes(n.toLowerCase()) && !SAFE_WORDS.includes(n.toLowerCase()));

const squadArb = fc.uniqueArray(nameToken, { minLength: 2, maxLength: 8 });
const safeWords = (min = 1, max = 10) =>
  fc.array(fc.constantFrom(...SAFE_WORDS), { minLength: min, maxLength: max });

const caseArb = fc.constantFrom('lower', 'upper', 'title', 'mixed');
function applyCase(w, mode) {
  if (mode === 'upper') return w.toUpperCase();
  if (mode === 'title') return w[0].toUpperCase() + w.slice(1);
  if (mode === 'mixed') return [...w].map((c, i) => (i % 2 ? c : c.toUpperCase())).join('');
  return w;
}

function seededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('commentary validator properties', () => {
  // Feature: krikbuzz-live, Property 28: Commentary validator rejects invented content
  // **Validates: Requirements 12.5**
  it('Property 28: Commentary validator rejects invented content - any digit is rejected', async () => {
    await fc.assert(
      fc.property(safeWords(0, 5), fc.integer({ min: 0, max: 9 }), safeWords(0, 5), (pre, d, post) => {
        const line = `${pre.join(' ')} ${d} ${post.join(' ')}`.trim();
        expect(validateLine(line, { squadNames: [] }).ok).toBe(false);
        const glued = `${pre.join(' ')}${d}${post.join(' ')}`;
        expect(validateLine(glued, { squadNames: [] }).ok).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 28: Commentary validator rejects invented content - any number word in any case is rejected', async () => {
    await fc.assert(
      fc.property(
        safeWords(1, 4),
        fc.constantFrom(...NUMBER_WORDS),
        caseArb,
        fc.constantFrom('', '.', '!', ',', '?'),
        safeWords(1, 4),
        (pre, word, mode, punct, post) => {
          const line = `${pre.join(' ')} ${applyCase(word, mode)}${punct} ${post.join(' ')}`;
          expect(validateLine(line, { squadNames: [] }).ok).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Property 28: Commentary validator rejects invented content - unknown capitalised name is rejected, squad names accepted', async () => {
    await fc.assert(
      fc.property(squadArb, nameToken, safeWords(1, 4), safeWords(1, 4), (squad, other, pre, post) => {
        fc.pre(!squad.some((n) => n.toLowerCase() === other.toLowerCase()));
        const squadNames = squad.map((n, i) => (i % 2 ? `${n} ${squad[(i + 1) % squad.length]}` : n));
        const known = new Set(squadNames.flatMap((n) => n.toLowerCase().split(/\s+/)));
        fc.pre(!known.has(other.toLowerCase()));

        const bad = `${pre.join(' ')} ${other} ${post.join(' ')}`;
        expect(validateLine(bad, { squadNames }).ok).toBe(false);

        // Full name and each part are accepted mid-sentence.
        for (const full of squadNames) {
          expect(validateLine(`${pre.join(' ')} ${full} ${post.join(' ')}`, { squadNames }).ok).toBe(true);
          for (const part of full.split(/\s+/)) {
            expect(validateLine(`${pre.join(' ')} ${part} ${post.join(' ')}`, { squadNames }).ok).toBe(true);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('Property 28: Commentary validator rejects invented content - length above 120 rejected, at most 120 clean lines accepted', async () => {
    await fc.assert(
      fc.property(fc.array(fc.constantFrom(...SAFE_WORDS), { minLength: 1, maxLength: 60 }), (words) => {
        const line = words.join(' ');
        const res = validateLine(line, { squadNames: [] });
        if (line.length > 120) expect(res.ok).toBe(false);
        else expect(res.ok).toBe(true);
      }),
      { numRuns: 100 },
    );
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 300 }), (n) => {
        const line = 'a'.repeat(n);
        expect(validateLine(line, { squadNames: [] }).ok).toBe(n <= 120);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 28: Commentary validator rejects invented content - clean lines from safe words, squad names and allowed words are accepted', async () => {
    await fc.assert(
      fc.property(
        squadArb,
        safeWords(1, 8),
        fc.constantFrom(...ALLOWED_CAPS),
        fc.constantFrom('', '.', '!'),
        (squad, words, cap, punct) => {
          const line = `${cap} ${squad[0]} ${words.join(' ')} ${squad[1]}${punct}`;
          fc.pre(line.length <= 120);
          expect(validateLine(line, { squadNames: squad }).ok).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Property 28: Commentary validator rejects invented content - every template line passes with squad names', async () => {
    await fc.assert(
      fc.property(
        nameToken,
        nameToken,
        fc.constantFrom(...TEMPLATE_KINDS),
        fc.integer({ min: 0, max: 0xffffffff }),
        (batter, bowler, kind, seed) => {
          fc.pre(batter !== bowler);
          const names = { b1: batter, w1: bowler };
          const ball = { batter: 'b1', bowler: 'w1' };
          const byKind = {
            dot: { runs: 0 }, single: { runs: 1 }, two: { runs: 2 }, three: { runs: 3 }, four: { runs: 4 },
            six: { runs: 6 }, wide: { extraType: 'wide', runs: 0 }, noball: { extraType: 'noball', runs: 0 },
            bye: { extraType: 'bye', runs: 1 },
          };
          const b = kind in byKind ? { ...ball, ...byKind[kind] } : { ...ball, wicket: true, dismissal: kind };
          const rng = seededRng(seed);
          const line = templateLine(b, names, rng);
          expect(line).not.toMatch(/[0-9]/);
          const res = validateLine(line, { squadNames: [batter, bowler] });
          expect(res, `${kind}: ${line}`).toEqual({ ok: true });
        },
      ),
      { numRuns: 300 },
    );
  });
});
