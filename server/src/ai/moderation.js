import { readFileSync } from 'node:fs';
import { normalise } from './normalise.js';

// Accepts an array of terms or an object of per-language arrays. Terms are
// normalised the same way as input so obfuscated input matches (Req 11.5-11.7).
export function loadBlocklist(raw) {
  const lists = Array.isArray(raw) ? [raw] : Object.values(raw ?? {});
  const terms = new Set();
  for (const list of lists) {
    for (const term of list) {
      const n = normalise(term).trim();
      if (n) terms.add(n);
    }
  }
  return [...terms];
}

const DEFAULT_BLOCKLIST = loadBlocklist(
  JSON.parse(readFileSync(new URL('./blocklist.json', import.meta.url), 'utf8')),
);

// Substring match on already-normalised text. Terms in `blocklist` must be normalised.
export function isBlocked(normalised, blocklist = DEFAULT_BLOCKLIST) {
  if (!normalised) return false;
  // Collapse every repeated letter on both sides so "fuuuck" (normalised to
  // "fuuck") still matches "fuck", and terms like "gaand" match "gaaand".
  const squash = (s) => s.replace(/(.)\1+/gsu, '$1');
  const haystack = squash(normalised);
  return blocklist.some((term) => haystack.includes(squash(term)));
}

export function moderate(text) {
  return { abusive: isBlocked(normalise(text)), source: 'local' };
}
