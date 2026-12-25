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

/**
 * A default-library line for one key (batter, bowler, outcome kind). Stricter than
 * validateLine: only that key's two names may appear, and a number word is allowed only when
 * it states the outcome itself ("two" on a two, "four" on a four, "six" on a six). Used to
 * build and check server/src/ai/library.json.
 */
export function validLibraryLine(line, { kind, batter, bowler, maxLen = 120 } = {}) {
  if (typeof line !== 'string') return false;
  const own = { single: /\bone\b/gi, two: /\btwo\b/gi, three: /\bthree\b/gi, four: /\bfours?\b/gi, six: /\bsix(es)?\b/gi }[kind];
  const checked = own ? line.replace(own, 'runs') : line;
  if (/free hit/i.test(line)) return false; // not part of this simulation
  if (kind !== 'wide' && /\bwide\b/i.test(line)) return false; // would read as an extra that did not happen
  return validateLine(checked, { squadNames: [batter, bowler].filter(Boolean), maxLen }).ok;
}
