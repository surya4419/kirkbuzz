// Shared generators for the Gemini/commentary properties (Phase 7b reuse).
import * as fc from 'fast-check';

const GOOD_WORDS = ['lovely', 'shot', 'through', 'the', 'covers', 'and', 'away', 'it', 'goes', 'beautifully', 'played', 'solid', 'defence'];

/** Lines that pass validateLine with no squad names (no digits, number words or invented names; <= 120 chars). */
export const arbValidGeminiLine = fc
  .array(fc.constantFrom(...GOOD_WORDS), { minLength: 2, maxLength: 12 })
  .map((w) => `${w.join(' ')}!`);

/** Lines that validateLine (or selectLine) must not accept as Gemini output. */
export const arbInvalidGeminiLine = fc.oneof(
  fc.constant(''),
  fc.constantFrom('   ', '\t\n'),
  arbValidGeminiLine.map((l) => `${l} 4 runs`),
  arbValidGeminiLine.map((l) => `${l} Zorblax`),
  arbValidGeminiLine.map((l) => `${l} for six`),
  arbValidGeminiLine.map((l) => `${l} ${'x'.repeat(130)}`),
);

export const arbGeminiLine = fc.oneof(
  { arbitrary: arbValidGeminiLine, weight: 3 },
  { arbitrary: arbInvalidGeminiLine, weight: 2 },
);

/** Map<seq, line> of valid and invalid Gemini lines, seqs drawn from 1..maxSeq. */
export const arbGeminiBatch = (maxSeq = 12) =>
  fc
    .uniqueArray(fc.tuple(fc.integer({ min: 1, max: maxSeq }), arbGeminiLine), {
      selector: ([seq]) => seq,
      maxLength: maxSeq,
    })
    .map((pairs) => new Map(pairs));
