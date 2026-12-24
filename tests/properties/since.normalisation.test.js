import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { normaliseSince } from '../../server/src/ws/replay.js';

describe('Property 10: since normalisation', () => {
  // **Validates: Requirements 7.15**
  it('Property 10: valid integers in [0, latest] are kept', async () => {
    await fc.assert(
      fc.property(fc.nat(100000), fc.nat(100000), (a, b) => {
        const latest = Math.max(a, b);
        const since = Math.min(a, b);
        expect(normaliseSince(since, latest)).toBe(since);
        expect(normaliseSince(String(since), latest)).toBe(since);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 10: invalid values normalise to latest', async () => {
    const invalid = (latest) =>
      fc.oneof(
        fc.constant(undefined),
        fc.constant(null),
        fc.integer({ min: -100000, max: -1 }),
        fc.integer({ min: latest + 1, max: latest + 100000 }),
        fc.double({ noInteger: true, noNaN: true, min: 0, max: 1e6 }).filter((x) => !Number.isInteger(x)),
        fc.constant(NaN),
        fc.constant(Infinity),
        fc.constantFrom('', 'abc', '-1', '1.5', ' 3', '1e3', '0x10'),
        fc.string().filter((s) => !/^\d+$/.test(s)),
        fc.integer({ min: latest + 1, max: latest + 100000 }).map(String),
        fc.boolean(),
        fc.constant({}),
        fc.constant([]),
      );
    await fc.assert(
      fc.property(
        fc.nat(100000).chain((latest) => fc.tuple(fc.constant(latest), invalid(latest))),
        ([latest, raw]) => {
          expect(normaliseSince(raw, latest)).toBe(latest);
        },
      ),
      { numRuns: 200 },
    );
  });
});
