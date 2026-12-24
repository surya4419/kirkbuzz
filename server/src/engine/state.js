// Engine state factory and outcome validation (Req 2.14).

export const OUTCOME_TYPES = ['runs', 'wide', 'noball', 'bye', 'legbye', 'wicket'];
export const DISMISSALS = ['bowled', 'caught', 'lbw', 'stumped', 'hitwicket', 'runout'];
export const MAX_BOWLER_BALLS = 24; // 4 overs

const newBatter = () => ({ runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: null });
const newBowler = () => ({ legalBalls: 0, runs: 0, wickets: 0, maxOvers: 4 });

/**
 * Create a fresh InningsState.
 * @param {object} o
 * @param {1|2} [o.innings]
 * @param {string} [o.battingTeam]
 * @param {string} [o.bowlingTeam]
 * @param {string[]} o.battingOrder  batter ids in batting order (first two open)
 * @param {string[]} o.bowlerIds     bowler ids available to the bowling team
 * @param {string} [o.bowler]        opening bowler (defaults to first of bowlerIds)
 * @param {number|null} [o.target]
 */
export function createInningsState({
  innings = 1,
  battingTeam = null,
  bowlingTeam = null,
  battingOrder = [],
  bowlerIds = [],
  bowler,
  target = null,
} = {}) {
  const batters = {};
  for (const id of battingOrder) batters[id] = newBatter();
  const bowlers = {};
  for (const id of bowlerIds) bowlers[id] = newBowler();
  return {
    innings,
    battingTeam,
    bowlingTeam,
    status: 'live',
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wide: 0, noball: 0, bye: 0, legbye: 0, total: 0 },
    striker: battingOrder[0] ?? null,
    nonStriker: battingOrder[1] ?? null,
    bowler: bowler ?? bowlerIds[0] ?? null,
    prevOverBowler: null,
    nextBatterIdx: 2,
    batters,
    bowlers,
    target,
    overBalls: [],
  };
}

const isInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

/**
 * Validate an outcome. Returns { ok: true } or { ok: false, reason }.
 * Reasons: INVALID_OUTCOME, UNKNOWN_TYPE, INVALID_RUNS, INVALID_DISMISSAL.
 */
export function validateOutcome(outcome) {
  if (outcome === null || typeof outcome !== 'object') {
    return { ok: false, reason: 'INVALID_OUTCOME' };
  }
  const { type, runs, dismissal } = outcome;
  if (!OUTCOME_TYPES.includes(type)) return { ok: false, reason: 'UNKNOWN_TYPE' };

  if (type === 'bye' || type === 'legbye') {
    if (!isInt(runs, 1, 6)) return { ok: false, reason: 'INVALID_RUNS' };
  } else if (type === 'wicket') {
    if (!DISMISSALS.includes(dismissal)) return { ok: false, reason: 'INVALID_DISMISSAL' };
    if (!isInt(runs ?? 0, 0, 3)) return { ok: false, reason: 'INVALID_RUNS' };
  } else if (!isInt(runs, 0, 6)) {
    return { ok: false, reason: 'INVALID_RUNS' };
  }
  return { ok: true };
}
