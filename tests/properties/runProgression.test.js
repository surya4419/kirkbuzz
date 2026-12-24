// Feature: krikbuzz-live, Property 41: Run progression series
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { runProgression } from '../../web/src/lib/runProgression.js';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { makeInningsState, arbOutcome } from './generators.js';
import { toBallRecord } from '../../server/src/sim/record.js';

/** Fold outcomes through the engine, returning the ball records it produced (in order). */
function history(innings, outcomes) {
  let s = makeInningsState({ innings, target: innings === 2 ? 150 : null });
  const balls = [];
  for (const o of outcomes) {
    const r = applyBall(s, o);
    if (!r.ok) continue;
    s = r.state;
    // Stored record shape (1-based over), as the client receives it.
    balls.push(toBallRecord({ matchId: 'm', seq: 0, cycle: 0, ball: r.ball, names: new Map(), timestamp: 0 }));
  }
  return balls;
}

const arbOutcomes = fc.array(arbOutcome, { maxLength: 140 });

const arbCase = fc.record({
  cycle: fc.integer({ min: 1, max: 3 }),
  innings: fc.constantFrom(1, 2),
  target: arbOutcomes,
  otherInnings: arbOutcomes,
  otherCycle: arbOutcomes,
  otherCycleInnings: fc.constantFrom(1, 2),
  dupIdx: fc.array(fc.nat(200), { maxLength: 10 }),
  sortKeys: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 400, maxLength: 400 }),
});

describe('Property 41: Run progression series', () => {
  it('one cumulative point per completed over of the selected cycle+innings (Validates: Requirements 17.11)', async () => {
    await fc.assert(
      fc.property(arbCase, (c) => {
        const own = history(c.innings, c.target).map((b, i) => ({ ...b, cycle: c.cycle, seq: i + 1 }));
        const otherInn = history(c.innings === 1 ? 2 : 1, c.otherInnings).map((b, i) => ({
          ...b,
          cycle: c.cycle,
          seq: i + 1, // seq collides with the selected history on purpose
        }));
        const otherCyc = history(c.otherCycleInnings, c.otherCycle).map((b, i) => ({
          ...b,
          cycle: c.cycle + 1,
          seq: i + 1,
        }));

        // Reference: from the engine's own running score at each over's sixth legal ball.
        const expected = [];
        let legal = 0;
        for (const b of own) {
          if (!b.legal) continue;
          legal += 1;
          if (legal % 6 === 0) expected.push({ over: legal / 6, runs: b.score.runs });
        }

        const dups = c.dupIdx.filter((i) => own.length > 0).map((i) => ({ ...own[i % own.length] }));
        const all = [...own, ...dups, ...otherInn, ...otherCyc];
        const input = all
          .map((b, i) => ({ b, k: c.sortKeys[i % c.sortKeys.length] }))
          .sort((x, y) => x.k - y.k)
          .map((x) => x.b);
        const snapshot = structuredClone(input);

        const out = runProgression(input, { cycle: c.cycle, innings: c.innings });

        expect(out).toEqual(expected);
        expect(out.map((p) => p.over)).toEqual(out.map((_, i) => i + 1));
        for (let i = 1; i < out.length; i++) expect(out[i].runs).toBeGreaterThanOrEqual(out[i - 1].runs);
        expect(input).toEqual(snapshot);
      }),
      { numRuns: 100 },
    );
  });
});
