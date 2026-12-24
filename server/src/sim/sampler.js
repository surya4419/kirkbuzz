/**
 * Delivery outcome sampler (Req 3.4).
 * Weights are percentages and total 100.
 */
export const OUTCOME_WEIGHTS = Object.freeze([
  { key: 'dot', weight: 33 },
  { key: 'single', weight: 34 },
  { key: 'two', weight: 8 },
  { key: 'three', weight: 1 },
  { key: 'four', weight: 11 },
  { key: 'six', weight: 5 },
  { key: 'wicket', weight: 4.5 },
  { key: 'extras', weight: 3.5 },
]);

const RUNS = { dot: 0, single: 1, two: 2, three: 3, four: 4, six: 6 };
const DISMISSALS = ['bowled', 'caught', 'caught', 'lbw', 'stumped', 'runout'];

/** Pick a category key from one rng draw. */
export function sampleCategory(rng) {
  const x = rng() * 100;
  let acc = 0;
  for (const { key, weight } of OUTCOME_WEIGHTS) {
    acc += weight;
    if (x < acc) return key;
  }
  return OUTCOME_WEIGHTS[OUTCOME_WEIGHTS.length - 1].key;
}

/** Draw an engine Outcome using the injected rng. */
export function sampleOutcome(rng) {
  const key = sampleCategory(rng);
  if (key in RUNS) return { type: 'runs', runs: RUNS[key] };
  if (key === 'wicket') {
    const dismissal = DISMISSALS[Math.floor(rng() * DISMISSALS.length)];
    return { type: 'wicket', dismissal, runs: 0 };
  }
  // extras: wide 60%, no-ball 25%, bye 7.5%, leg bye 7.5%
  const y = rng();
  if (y < 0.6) return { type: 'wide', runs: 0 };
  if (y < 0.85) return { type: 'noball', runs: 0 };
  if (y < 0.925) return { type: 'bye', runs: 1 };
  return { type: 'legbye', runs: 1 };
}
