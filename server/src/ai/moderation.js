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
/**
 * Forms of the text that are checked, so common disguises still match:
 *  - as typed (normalised):              "fuuuck" -> "fuuck"
 *  - symbols inside words removed:       "f*u*c*k", "f.u.c.k" -> "fuck"; "sh!t" -> "shit"
 *  - runs of single letters joined:      "f u c k you" -> "fuck you"
 * Word gaps are kept in the first two forms, so "class hit" never reads as "shit".
 */
export function variants(normalised) {
  // "!" or "|" between letters is a disguised "i" ("sh!t"); other symbols inside words go.
  const noSymbols = normalised.replace(/(?<=\p{L})[!|](?=\p{L})/gu, 'i').replace(/[^\p{L}\p{M}\p{N}\s]+/gu, '');
  const joinedSingles = noSymbols.replace(/\b(?:\p{L}\s+){2,}\p{L}\b/gu, (m) => m.replace(/\s+/g, ''));
  return [...new Set([normalised, noSymbols, joinedSingles])];
}

export function isBlocked(normalised, blocklist = DEFAULT_BLOCKLIST) {
  if (!normalised) return false;
  // Collapse every repeated letter on both sides so "fuuuck" (normalised to
  // "fuuck") still matches "fuck", and terms like "gaand" match "gaaand".
  const squash = (s) => s.replace(/(.)\1+/gsu, '$1');
  const forms = variants(normalised).map(squash);
  return blocklist.some((term) => {
    const t = squash(term);
    return forms.some((f) => f.includes(t));
  });
}

export function moderate(text) {
  return { abusive: isBlocked(normalise(text)), source: 'local' };
}
