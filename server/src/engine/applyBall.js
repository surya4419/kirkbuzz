// Pure cricket engine step (Req 2.1-2.5, 2.8, 2.9, 2.12-2.15).
import { validateOutcome } from './state.js';
import { formatOvers, runRate } from './format.js';
import { selectBowler } from './bowlerSelect.js';

const MAX_WICKETS = 10;
const MAX_LEGAL_BALLS = 120;

const fail = (reason, state) => ({ ok: false, error: { reason }, state });

/**
 * Apply one outcome to an innings state.
 * Never mutates `state`. On any error the original `state` object is returned.
 *
 * @returns {{ ok: true, state: object, ball: object }
 *         | { ok: false, error: { reason: string }, state: object }}
 */
export function applyBall(state, outcome) {
  if (state?.status === 'ended') return fail('INNINGS_ENDED', state);

  const valid = validateOutcome(outcome);
  if (!valid.ok) return fail(valid.reason, state);

  const s = structuredClone(state);
  const { type } = outcome;
  const r = outcome.runs ?? 0;
  const legal = type !== 'wide' && type !== 'noball';
  const isWicket = type === 'wicket';
  const isRunOut = isWicket && outcome.dismissal === 'runout';

  const batterId = s.striker;
  const nonStrikerId = s.nonStriker;
  const bowlerId = s.bowler;
  const overIndex = Math.floor(s.legalBalls / 6);

  // Runs split: batter runs vs extras.
  //   wide:       1 penalty + any runs run, all extras
  //   no ball:    1 penalty extra; runs hit off the bat go to the batter
  //   bye/legbye: all extras, bowler not charged
  let batRuns = 0;
  let extras = 0;
  let extraType = null;
  if (type === 'runs' || isWicket) {
    batRuns = r;
  } else if (type === 'wide') {
    extras = 1 + r;
    extraType = 'wide';
  } else if (type === 'noball') {
    batRuns = r;
    extras = 1;
    extraType = 'noball';
  } else if (type === 'bye' || type === 'legbye') {
    extras = r;
    extraType = type;
  }
  const scoringShot = type === 'runs' || type === 'noball';
  const total = batRuns + extras;

  // Team totals.
  s.runs += total;
  if (extraType) {
    s.extras[extraType] += extras;
    s.extras.total += extras;
  }

  // Batter.
  const batter = s.batters[batterId];
  if (batter) {
    batter.runs += batRuns;
    if (type !== 'wide') batter.balls += 1;
    if (scoringShot && r === 4) batter.fours += 1;
    if (scoringShot && r === 6) batter.sixes += 1;
  }

  // Bowler (byes and leg byes are not charged; run outs give no wicket).
  const bowler = s.bowlers[bowlerId];
  if (bowler) {
    if (legal) bowler.legalBalls += 1;
    bowler.runs += type === 'bye' || type === 'legbye' ? 0 : total;
    if (isWicket && !isRunOut) bowler.wickets += 1;
  }

  if (legal) s.legalBalls += 1;

  // Wicket: striker is out, next batter takes his place.
  if (isWicket) {
    s.wickets += 1;
    if (batter) {
      batter.out = true;
      batter.dismissal = outcome.dismissal;
    }
    const ids = Object.keys(s.batters);
    s.striker = s.nextBatterIdx < ids.length ? ids[s.nextBatterIdx] : null;
    s.nextBatterIdx += 1;
  }

  // Strike swap for odd runs run by the batters.
  if (r % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];

  // Innings end.
  const chased = s.innings === 2 && s.target != null && s.runs > s.target;
  const ended = s.wickets >= MAX_WICKETS || s.legalBalls >= MAX_LEGAL_BALLS || chased;
  if (ended) s.status = 'ended';

  // End of over.
  const overComplete = legal && s.legalBalls % 6 === 0;
  if (overComplete && !ended) {
    [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
    s.prevOverBowler = bowlerId;
    const pick = selectBowler(s);
    if (!pick.ok) return fail(pick.reason, state);
    s.bowler = pick.bowler;
  }

  const ball = {
    innings: s.innings,
    over: overIndex,
    ball: s.legalBalls - overIndex * 6,
    delivery: s.overBalls.length + 1,
    legal,
    batter: batterId,
    nonStriker: nonStrikerId,
    bowler: bowlerId,
    runs: batRuns,
    extras,
    extraType,
    totalRuns: total,
    wicket: isWicket,
    dismissal: isWicket ? outcome.dismissal : null,
    score: {
      runs: s.runs,
      wickets: s.wickets,
      overs: formatOvers(s.legalBalls),
      runRate: runRate(s.runs, s.legalBalls),
      target: s.target ?? null,
    },
  };

  if (overComplete) s.overBalls = [];
  else s.overBalls.push(ball);

  return { ok: true, state: s, ball };
}
