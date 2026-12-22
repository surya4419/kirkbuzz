// Test ID: U-CONTRAST (task 9.9). Validates: Requirements 16.7
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles/tokens.css', import.meta.url), 'utf8');

function block(selector) {
  const i = css.indexOf(selector + ' {');
  if (i < 0) throw new Error('missing ' + selector);
  const body = css.slice(css.indexOf('{', i) + 1, css.indexOf('}', i));
  const out = {};
  for (const m of body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2];
  return out;
}

const themes = {
  light: block(":root[data-theme='light']"),
  dark: block(":root[data-theme='dark']"),
};

function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) =>
    v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground token, background token, minimum ratio]
const PAIRS = [
  ['ink', 'bg', 4.5],
  ['ink', 'surface', 4.5],
  ['ink-muted', 'bg', 4.5],
  ['ink-muted', 'surface', 4.5],
  ['accent', 'bg', 4.5],
  ['accent', 'surface', 4.5],
  // chip text and borders on surface/bg
  ['four', 'surface', 4.5],
  ['four', 'bg', 4.5],
  ['six', 'surface', 4.5],
  ['six', 'bg', 4.5],
  ['wicket', 'surface', 4.5],
  ['wicket', 'bg', 4.5],
  ['extra', 'surface', 4.5],
  ['extra', 'bg', 4.5],
  // filled wicket chip: text-surface on bg-wicket
  ['surface', 'wicket', 4.5],
  // runs chip border-ink
  ['ink', 'surface', 3],
  ['ink', 'bg', 3],
];

describe('U-CONTRAST WCAG contrast of design tokens (Req 16.7)', () => {
  it('U-CONTRAST parses all tokens for both themes', () => {
    for (const t of Object.values(themes)) {
      for (const k of ['bg', 'surface', 'ink', 'ink-muted', 'accent', 'four', 'six', 'wicket', 'extra', 'border']) {
        expect(t[k], k).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  // Every border colour actually used by chips in BallChip.jsx must reach 3:1 (Req 16.7).
  const chipSrc = readFileSync(new URL('../web/src/components/BallChip.jsx', import.meta.url), 'utf8');
  const kindBlock = chipSrc.slice(chipSrc.indexOf('KIND_CLASS = {'), chipSrc.indexOf('};'));
  const chipBorders = new Map();
  for (const line of kindBlock.split('\n')) {
    const m = line.match(/^\s*(\w+):\s*'([^']*)'/);
    if (!m) continue;
    for (const c of m[2].split(/\s+/)) {
      const t = c.match(/^border-([a-z][\w-]*)$/);
      if (t && !['dashed', 'solid', 'dotted'].includes(t[1])) chipBorders.set(`${m[1]}:${t[1]}`, t[1]);
    }
  }

  it('U-CONTRAST finds a border colour for every chip kind', () => {
    const kinds = new Set([...chipBorders.keys()].map((k) => k.split(':')[0]));
    expect([...kinds].sort()).toEqual(['bye', 'dot', 'four', 'noball', 'runs', 'six', 'wicket', 'wide']);
  });

  it('U-CONTRAST chips do not use the faint border token', () => {
    expect([...chipBorders.values()]).not.toContain('border');
  });

  for (const [theme, tokens] of Object.entries(themes)) {
    for (const [key, tok] of chipBorders) {
      for (const bg of ['bg', 'surface']) {
        it(`U-CONTRAST ${theme}: chip ${key} border on ${bg} >= 3:1`, () => {
          const r = ratio(tokens[tok], tokens[bg]);
          expect(r, `${tokens[tok]} on ${tokens[bg]} = ${r.toFixed(2)}`).toBeGreaterThanOrEqual(3);
        });
      }
    }
  }

  for (const [theme, tokens] of Object.entries(themes)) {
    for (const [fg, bg, min] of PAIRS) {
      it(`U-CONTRAST ${theme}: ${fg} on ${bg} >= ${min}:1`, () => {
        const r = ratio(tokens[fg], tokens[bg]);
        expect(r, `${tokens[fg]} on ${tokens[bg]} = ${r.toFixed(2)}`).toBeGreaterThanOrEqual(min);
      });
    }
  }
});
