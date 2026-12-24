/**
 * Scorecard from stored balls (spec section 22, `Innings`).
 *
 * The balls of one cycle are replayed through the same pure engine that
 * produced them, so the scorecard can never disagree with the live score.
 * Maidens and fall of wickets come from the balls themselves.
 */
import { applyBall } from '../engine/applyBall.js';
import { formatOvers, runRate } from '../engine/format.js';
import { newInningsState, playerNameMap } from './roster.js';
import { dismissalType } from './record.js';
import { outcomeFromBall } from './simulator.js';

const round2 = (n) => Math.round(n * 100) / 100;

const DISMISSAL_LABEL = {
  bowled: (b) => `b ${b}`,
  lbw: (b) => `lbw b ${b}`,
  caught: (b) => `caught, b ${b}`,
  stumped: (b) => `stumped, b ${b}`,
  hitwicket: (b) => `hit wicket, b ${b}`,
  runout: () => 'run out',
};

/** Human dismissal text for a wicket ball, e.g. "lbw b K. Das" or "run out". */
export function dismissalText(ball) {
  const type = dismissalType(ball);
  const label = DISMISSAL_LABEL[type];
  return label ? label(ball.bowler) : String(type ?? 'out');
}

/**
 * Replay one cycle's balls (ascending seq) innings by innings.
 * Returns [{ state, balls }] for each innings present. Stops at the first ball
 * the engine rejects, so a damaged record can never produce a wrong total.
 */
export function foldInnings(cycleBalls) {
  const out = [];
  let cur = null;
  for (const b of [...cycleBalls].sort((x, y) => x.seq - y.seq)) {
    if (!cur || b.innings !== cur.innings) {
      // Target for innings 2: the innings 1 total; if innings 1 is not in view, take it from the ball.
      const firstTotal = out[0]?.state.runs ?? (b.score?.target != null ? b.score.target - 1 : null);
      cur = { innings: b.innings, state: newInningsState(b.innings, b.innings === 2 ? firstTotal : null), balls: [] };
      out.push(cur);
    }
    const r = applyBall(cur.state, outcomeFromBall(b));
    if (!r.ok) break;
    cur.state = r.state;
    cur.balls.push(b);
  }
  return out.map(({ state, balls }) => ({ state, balls }));
}

/** Count maidens: complete overs (6 legal balls) with no runs charged to the bowler. */
function maidensByBowler(balls) {
  const overs = new Map(); // `${bowlerId}:${over}` -> { legal, charged }
  for (const b of balls) {
    const key = `${b.bowlerId}:${b.over}`;
    const o = overs.get(key) ?? { bowlerId: b.bowlerId, legal: 0, charged: 0 };
    if (b.legal) o.legal += 1;
    if (b.extraType !== 'bye' && b.extraType !== 'legbye') o.charged += b.totalRuns ?? 0;
    overs.set(key, o);
  }
  const m = new Map();
  for (const o of overs.values()) if (o.legal === 6 && o.charged === 0) m.set(o.bowlerId, (m.get(o.bowlerId) ?? 0) + 1);
  return m;
}

/** One `Innings` object from a folded innings. */
export function toInnings({ state, balls }, names = playerNameMap()) {
  const nameOf = (id) => names.get(id) ?? id;
  const wicketBall = new Map(balls.filter((b) => b.wicket).map((b) => [b.batterId, b]));
  const live = state.status !== 'ended';
  const batting = Object.entries(state.batters)
    .filter(([id, b]) => b.balls > 0 || b.out || id === state.striker || id === state.nonStriker)
    .map(([id, b]) => ({
      playerId: id,
      name: nameOf(id),
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.balls > 0 ? round2((b.runs * 100) / b.balls) : 0,
      dismissal: b.out ? dismissalText(wicketBall.get(id) ?? { dismissal: b.dismissal, bowler: '' }) : 'not out',
      onStrike: live && id === state.striker,
      atCrease: live && (id === state.striker || id === state.nonStriker),
    }));
  const maidens = maidensByBowler(balls);
  const bowling = Object.entries(state.bowlers)
    .filter(([, b]) => b.legalBalls > 0 || b.runs > 0)
    .map(([id, b]) => ({
      playerId: id,
      name: nameOf(id),
      overs: formatOvers(b.legalBalls),
      maidens: maidens.get(id) ?? 0,
      runs: b.runs,
      wickets: b.wickets,
      economy: b.legalBalls > 0 ? round2((b.runs * 6) / b.legalBalls) : 0,
      current: live && id === state.bowler,
    }));
  const e = state.extras;
  return {
    innings: state.innings,
    battingTeam: state.battingTeam,
    bowlingTeam: state.bowlingTeam,
    status: state.status,
    runs: state.runs,
    wickets: state.wickets,
    overs: formatOvers(state.legalBalls),
    runRate: runRate(state.runs, state.legalBalls),
    target: state.target == null ? null : state.target + 1,
    extras: { wides: e.wide, noBalls: e.noball, byes: e.bye, legByes: e.legbye ?? 0, total: e.total },
    batting,
    bowling,
    fallOfWickets: balls
      .filter((b) => b.wicket)
      .map((b) => ({ wicket: b.score.wickets, runs: b.score.runs, over: b.score.overs, player: b.batter })),
  };
}

/** Scorecard for one cycle: [Innings] in innings order. */
export function buildScorecard(cycleBalls, names) {
  return foldInnings(cycleBalls).map((inn) => toInnings(inn, names));
}

/** Result text once innings 2 has ended, else null. */
export function resultText(innings) {
  const [first, second] = innings;
  if (!first || !second || second.status !== 'ended') return null;
  if (second.runs > first.runs) {
    const left = 10 - second.wickets;
    return `${second.battingTeam} won by ${left} ${left === 1 ? 'wicket' : 'wickets'}`;
  }
  if (second.runs === first.runs) return 'Match tied';
  const margin = first.runs - second.runs;
  return `${first.battingTeam} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`;
}
