import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  CHIP_LABELS,
  chipKind,
  chipLabel,
  chipAriaLabel,
  currentOverBalls,
} from '../../web/src/components/ballChip.js';

const WORDS = {
  wicket: 'wicket',
  wide: 'wide',
  noball: 'no ball',
  bye: 'byes',
  six: 'six runs',
  four: 'four runs',
  dot: 'no run',
};
const RUN_WORDS = { 1: 'one run', 2: 'two runs', 3: 'three runs' };

const ballArb = fc.record({
  innings: fc.integer({ min: 1, max: 2 }),
  over: fc.integer({ min: 0, max: 19 }),
  ball: fc.integer({ min: 1, max: 6 }),
  seq: fc.integer({ min: 1, max: 1000 }),
  runs: fc.constantFrom(0, 1, 2, 3, 4, 6),
  wicket: fc.boolean(),
  extraType: fc.constantFrom(null, 'wide', 'noball', 'bye'),
  dismissal: fc.constantFrom(null, 'bowled', 'caught', 'run_out'),
});

describe('Property 38: Ball chip labelling', () => {
  it('Property 38: label is non-empty and in the allowed set', () => {
    fc.assert(
      fc.property(ballArb, (b) => {
        const label = chipLabel(b);
        expect(label.length).toBeGreaterThan(0);
        expect(CHIP_LABELS).toContain(label);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 38: aria-label has over.ball position and outcome words', () => {
    fc.assert(
      fc.property(ballArb, (b) => {
        const aria = chipAriaLabel(b);
        expect(aria).toContain(`${b.over}.${b.ball}`);
        const kind = chipKind(b);
        const word = WORDS[kind] ?? RUN_WORDS[b.runs];
        expect(aria).toContain(word);
      }),
      { numRuns: 200 },
    );
  });

  it('Property 38: over tape has one chip per delivery of the current over, in order, and clears on a new over', () => {
    const overArb = fc.record({
      sizes: fc.array(fc.integer({ min: 1, max: 8 }), { minLength: 1, maxLength: 5 }),
      flags: fc.array(ballArb, { minLength: 40, maxLength: 40 }),
    });
    fc.assert(
      fc.property(overArb, ({ sizes, flags }) => {
        const balls = [];
        let seq = 0;
        let k = 0;
        sizes.forEach((n, over) => {
          for (let i = 1; i <= n; i++) {
            balls.push({ ...flags[k++ % flags.length], innings: 1, over, ball: i, seq: ++seq });
          }
        });
        const lastOver = sizes.length - 1;
        const tape = currentOverBalls(balls);
        expect(tape).toHaveLength(sizes[lastOver]);
        expect(tape.every((b) => b.over === lastOver)).toBe(true);
        expect(tape.map((b) => b.seq)).toEqual([...tape.map((b) => b.seq)].sort((a, c) => a - c));
        // new over clears the tape to just the new delivery
        const next = { ...flags[0], innings: 1, over: lastOver + 1, ball: 1, seq: seq + 1 };
        expect(currentOverBalls([...balls, next])).toEqual([next]);
      }),
      { numRuns: 100 },
    );
    expect(currentOverBalls([])).toEqual([]);
  });
});

describe('currentOverBalls across replay cycles', () => {
  it('excludes the same innings/over from an earlier cycle', () => {
    const mk = (seq, cycle, ball) => ({ seq, cycle, innings: 2, over: 4, ball, legal: true, totalRuns: 0, extraType: null, wicket: false });
    const old = [1, 2, 3, 4, 5, 6].map((b) => mk(b, 1, b));
    const cur = [mk(7, 2, 1), mk(8, 2, 2)];
    expect(currentOverBalls([...old, ...cur])).toEqual(cur);
  });
});
