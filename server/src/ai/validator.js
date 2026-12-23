// Commentary_Validator (Req 12.2, 12.5). Conservative: a false rejection only costs a fallback line.

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
  'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'hundred', 'thousand',
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'twentieth', 'thirtieth', 'fortieth', 'fiftieth', 'hundredth', 'thousandth',
];

const NUMBER_WORD_RE = new RegExp(`\\b(?:${NUMBER_WORDS.join('|')})\\b`, 'i');

/** Common capitalised words that are not person names. Compared lower-cased. */
const ALLOW_LIST = new Set([
  'i', 'a', 'an', 'the', 'and', 'but', 'what', 'how', 'that', 'this', 'it', 'its', 'he', 'she',
  'they', 'we', 'no', 'wow', 'oh', 'ah', 'yes', 'well', 'now', 'just', 'out', 'gone', 'wide',
  'bowled', 'caught', 'lbw', 'stumped', 'six', 'four', 'dot', 'bye', 'byes', 'free', 'hit',
  'ok', 'over', 'ball', 'what', 'good', 'great', 'superb', 'lovely', 'huge', 'big',
]);

function knownNameTokens(squadNames) {
  const set = new Set();
  for (const n of squadNames ?? []) {
    for (const part of String(n).toLowerCase().split(/[^a-z']+/)) if (part) set.add(part);
  }
  return set;
}

/**
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function validateLine(line, { squadNames = [], maxLen = 120 } = {}) {
  if (typeof line !== 'string' || line.trim() === '') return { ok: false, reason: 'EMPTY' };
  if (line.length > maxLen) return { ok: false, reason: 'TOO_LONG' };
  if (/[0-9]/.test(line)) return { ok: false, reason: 'DIGIT' };
  if (NUMBER_WORD_RE.test(line)) return { ok: false, reason: 'NUMBER_WORD' };

  const known = knownNameTokens(squadNames);
  const re = /[A-Za-z][A-Za-z']*/g;
  let m;
  while ((m = re.exec(line)) !== null) {
    const word = m[0];
    if (!/^[A-Z]/.test(word)) continue;
    const lower = word.toLowerCase();
    if (known.has(lower) || ALLOW_LIST.has(lower)) continue;
    // Sentence start: beginning of the line or after . ! ? (optionally with quotes/spaces).
    const before = line.slice(0, m.index);
    if (/(^|[.!?]["')\]]*\s+|^["'(\[]+)$/.test(before) || before.trim() === '') continue;
    return { ok: false, reason: 'UNKNOWN_NAME' };
  }
  return { ok: true };
}
