// Local moderation filter cases (spec section 15, C4 and C5). The Gemini check runs after
// this filter; these cases must be decided by the local filter alone (C7: model down).
import { describe, it, expect } from 'vitest';
import { normalise } from '../../server/src/ai/normalise.js';
import { isBlocked } from '../../server/src/ai/moderation.js';

const blocked = (t) => isBlocked(normalise(t));

describe('C4 abuse is blocked in every language and disguise', () => {
  it.each([
    'you are a f*u*c*k*i*n*g idiot', // symbols inside the word
    'f u c k you', // spaced letters
    'what a sh!t shot', // ! for i
    'sh1t', // digit for letter
    'FUUUUCK', // repeated letters, capitals
    'b.i.t.c.h',
    'madarchod', // Hinglish
    'm@d@rch0d',
    'bhen-chod',
    'चूतिया', // Hindi
    'nee yamma lanja', // Telugu in Latin script
    'nuvvu dengey ra',
    'లంజ', // Telugu script
    'దెంగు',
  ])('%s', (t) => expect(blocked(t)).toBe(true));
});

describe('C5 normal cricket talk is allowed', () => {
  it.each([
    'What a six!',
    'class hit by Varma', // "class hit" must not read as a swear word
    'that was a scorcher',
    'Das is bowling a peach',
    'Shot! What a cover drive',
    'Dengue season?? no, a dot ball',
    'great shot!!',
    'he is a big hitter',
    'Gill pulls it fine',
    'a b c',
  ])('%s', (t) => expect(blocked(t)).toBe(false));
});
