import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { arbStateAndOutcome } from './generators.js';

describe('applyBall properties', () => {
  // Feature: krikbuzz-live, Property 1: applyBall is pure and deterministic
  // **Validates: Requirements 2.1**
  it('Property 1: applyBall is pure and deterministic', async () => {
    await fc.assert(
      fc.property(arbStateAndOutcome, ({ state, outcome }) => {
        const stateBefore = structuredClone(state);
        const outcomeBefore = structuredClone(outcome);

        const r1 = applyBall(state, outcome);
        const r2 = applyBall(state, outcome);

        expect(r1.ok).toBe(true);
        expect(r1).toEqual(r2);
        expect(state).toEqual(stateBefore);
        expect(outcome).toEqual(outcomeBefore);
        if (r1.ok) expect(r1.state).not.toBe(state);
      }),
      { numRuns: 200 },
    );
  });
});
