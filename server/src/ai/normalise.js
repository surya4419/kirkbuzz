// Moderation text normalisation (Req 11.5, 11.6).
// Only Latin combining diacritics (U+0300-U+036F) are removed, so Devanagari
// and Telugu vowel signs and viramas stay intact.
const SUBSTITUTIONS = {
  '@': 'a',
  '0': 'o',
  '$': 's',
  '1': 'i',
  '3': 'e',
  '5': 's',
  '7': 't',
};

export function normalise(text) {
  const lowered = String(text ?? '').toLowerCase();
  const stripped = lowered.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let out = '';
  for (const ch of stripped) out += SUBSTITUTIONS[ch] ?? ch;
  return out.replace(/(.)\1{2,}/gsu, '$1$1');
}
