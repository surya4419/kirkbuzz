import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { parseBallInterval } from '../../server/src/config.js';

// Feature: krikbuzz-live, Property 16: Ball interval parsing
// **Validates: Requirements 3.2, 3.3**

const inRange = fc.integer({ min: 500, max: 3000 });
const outOfRangeInt = fc.oneof(
  fc.integer({ min: -1_000_000, max: 499 }),
  fc.integer({ min: 3001, max: 1_000_000 }),
);
const ws = fc.stringMatching(/^[ \t\r\n]{0,3}$/);

const expectDefault = (r) => {
  expect(r.value).toBe(2500);
  expect(typeof r.warning).toBe('string');
  expect(r.warning.length).toBeGreaterThan(0);
};

describe('Property 16: Ball interval parsing', () => {
  it('keeps any integer in 500..3000 (as number or string) with no warning', async () => {
    await fc.assert(
      fc.property(inRange, (n) => {
        for (const raw of [n, String(n), `+${n}`]) {
          const r = parseBallInterval(raw);
          expect(r.value).toBe(n);
          expect(r.warning).toBeUndefined();
        }
      }),
    );
  });

  it('tolerates surrounding whitespace around in-range integers', async () => {
    await fc.assert(
      fc.property(inRange, ws, ws, (n, a, b) => {
        const r = parseBallInterval(`${a}${n}${b}`);
        expect(r.value).toBe(n);
        expect(r.warning).toBeUndefined();
      }),
    );
  });

  it('falls back to 2500 with a warning for out-of-range integers', async () => {
    await fc.assert(
      fc.property(outOfRangeInt, (n) => {
        expectDefault(parseBallInterval(n));
        expectDefault(parseBallInterval(String(n)));
      }),
    );
  });

  it('falls back to 2500 with a warning for non-integer floats', async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: -5000, max: 5000, noNaN: true }).filter((d) => !Number.isInteger(d)),
        (d) => {
          expectDefault(parseBallInterval(d));
          expectDefault(parseBallInterval(String(d)));
        },
      ),
    );
  });

  it('falls back with a warning for non-numeric strings', async () => {
    await fc.assert(
      fc.property(
        fc.string().filter((s) => s.trim() !== '' && !/^[+-]?\d+$/.test(s.trim())),
        (s) => expectDefault(parseBallInterval(s)),
      ),
    );
  });

  it('falls back with a warning for NaN, Infinity, booleans, and objects', () => {
    for (const raw of [NaN, Infinity, -Infinity, true, false, {}, '1e3', '0x1F4', '2500.0']) {
      expectDefault(parseBallInterval(raw));
    }
  });

  it('returns 2500 with no warning when unset, null, empty, or whitespace-only', async () => {
    for (const raw of [undefined, null, '']) {
      expect(parseBallInterval(raw)).toEqual({ value: 2500 });
    }
    await fc.assert(
      fc.property(ws, (s) => {
        const r = parseBallInterval(s);
        expect(r.value).toBe(2500);
        expect(r.warning).toBeUndefined();
      }),
    );
  });

  it('handles boundary values 499/500/3000/3001', () => {
    expect(parseBallInterval('500')).toEqual({ value: 500 });
    expect(parseBallInterval('3000')).toEqual({ value: 3000 });
    expectDefault(parseBallInterval('499'));
    expectDefault(parseBallInterval('3001'));
    expectDefault(parseBallInterval(499));
    expectDefault(parseBallInterval(3001));
  });

  it('always returns a value that is 2500 or an in-range integer', async () => {
    await fc.assert(
      fc.property(fc.anything(), (raw) => {
        const r = parseBallInterval(raw);
        expect(Number.isInteger(r.value)).toBe(true);
        expect(r.value >= 500 && r.value <= 3000).toBe(true);
        if (r.warning !== undefined) expect(r.value).toBe(2500);
      }),
    );
  });
});
