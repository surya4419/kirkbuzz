// Shared fast-check generators for engine property tests.
import * as fc from 'fast-check';
import { createInningsState, DISMISSALS } from '../../server/src/engine/state.js';
import { applyBall } from '../../server/src/engine/applyBall.js';

export const BATTER_IDS = Array.from({ length: 11 }, (_, i) => `b${i + 1}`);
export const BOWLER_IDS = ['w1', 'w2', 'w3', 'w4', 'w5'];

/**
 * Standard test InningsState: 11 batters, 5 bowlers (4-over cap and rotation feasible).
 * @param {{innings?: 1|2, target?: number|null}} [opts]
 */
export function makeInningsState({ innings = 1, target = null } = {}) {
  return createInningsState({
    innings,
    battingTeam: 'bat',
    bowlingTeam: 'bowl',
    battingOrder: [...BATTER_IDS],
    bowlerIds: [...BOWLER_IDS],
    target: innings === 2 ? target : null,
  });
}

/** Arbitrary for a standard state (either innings, optional target on innings 2). */
export const arbInitialState = fc
  .record({
    innings: fc.constantFrom(1, 2),
    target: fc.option(fc.integer({ min: 0, max: 250 }), { nil: null }),
  })
  .map(({ innings, target }) => makeInningsState({ innings, target }));

/** Arbitrary for a valid Outcome (always passes validateOutcome). */
export const arbOutcome = fc.oneof(
  { arbitrary: fc.record({ type: fc.constant('runs'), runs: fc.integer({ min: 0, max: 6 }) }), weight: 6 },
  { arbitrary: fc.record({ type: fc.constantFrom('wide', 'noball'), runs: fc.integer({ min: 0, max: 6 }) }), weight: 2 },
  { arbitrary: fc.record({ type: fc.constantFrom('bye', 'legbye'), runs: fc.integer({ min: 1, max: 6 }) }), weight: 1 },
  {
    arbitrary: fc.record({
      type: fc.constant('wicket'),
      dismissal: fc.constantFrom(...DISMISSALS),
      runs: fc.integer({ min: 0, max: 3 }),
    }),
    weight: 1,
  },
);

/** Fold outcomes through the engine, skipping any the engine rejects. */
export function foldOutcomes(state, outcomes) {
  let s = state;
  for (const o of outcomes) {
    const r = applyBall(s, o);
    if (r.ok) s = r.state;
  }
  return s;
}

/** Arbitrary for a reachable, live (not ended) state built by folding generated outcomes. */
export const arbValidState = fc
  .tuple(arbInitialState, fc.array(arbOutcome, { maxLength: 150 }))
  .map(([init, outcomes]) => foldOutcomes(init, outcomes))
  .filter((s) => s.status === 'live');

/** Arbitrary for `{ state, outcome }`: a valid live state plus a valid next outcome. */
export const arbStateAndOutcome = fc.record({ state: arbValidState, outcome: arbOutcome });
