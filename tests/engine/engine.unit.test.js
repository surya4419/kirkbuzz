// Engine unit tests E1-E10 (Req 2.1-2.15, 19.1).
import { describe, it, expect } from 'vitest';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { createInningsState } from '../../server/src/engine/state.js';
import { formatOvers, runRate } from '../../server/src/engine/format.js';
import { selectBowler } from '../../server/src/engine/bowlerSelect.js';

const batters = (n = 11) => Array.from({ length: n }, (_, i) => `bat${i + 1}`);
const bowlers = (n = 5) => Array.from({ length: n }, (_, i) => `bowl${i + 1}`);
const fresh = (o = {}) =>
  createInningsState({ battingOrder: batters(), bowlerIds: bowlers(), ...o });
const apply = (s, o) => {
  const r = applyBall(s, o);
  expect(r.ok).toBe(true);
  return r;
};
const dot = { type: 'runs', runs: 0 };
const play = (s, outcomes) => outcomes.reduce((st, o) => apply(st, o).state, s);
const repeat = (o, n) => Array.from({ length: n }, () => o);

describe('Engine unit tests', () => {
  it('E1 wide adds 1 + runs as extras and keeps legal ball count', () => {
    const s = fresh();
    const r = apply(s, { type: 'wide', runs: 0 });
    expect(r.state.runs).toBe(1);
    expect(r.state.extras.wide).toBe(1);
    expect(r.state.extras.total).toBe(1);
    expect(r.state.legalBalls).toBe(0);
    expect(r.ball.legal).toBe(false);
    const r2 = apply(s, { type: 'wide', runs: 2 });
    expect(r2.state.runs).toBe(3);
    expect(r2.state.extras.wide).toBe(3);
    expect(r2.state.legalBalls).toBe(0);
    expect(r2.state.batters.bat1.runs).toBe(0);
  });

  it('E2 no-ball adds 1 + bat runs, legal balls unchanged, bat runs credited to the batter', () => {
    const r = apply(fresh(), { type: 'noball', runs: 4 });
    expect(r.state.runs).toBe(5);
    expect(r.state.extras.noball).toBe(1);
    expect(r.state.batters.bat1.runs).toBe(4);
    expect(r.state.batters.bat1.fours).toBe(1);
    expect(r.state.batters.bat1.balls).toBe(1); // the batter faced it
    expect(r.state.bowlers.bowl1.runs).toBe(5); // bowler charged penalty and bat runs
    expect(r.state.legalBalls).toBe(0);
    expect(r.ball.extraType).toBe('noball');
    expect(r.ball.runs).toBe(4);
    expect(r.ball.extras).toBe(1);
    expect(r.ball.totalRuns).toBe(5);
    expect(r.ball.legal).toBe(false);
  });
  it('E2b leg bye adds runs as extras, legal, bowler not charged', () => {
    const r = apply(fresh(), { type: 'legbye', runs: 1 });
    expect(r.state.runs).toBe(1);
    expect(r.state.extras.legbye).toBe(1);
    expect(r.state.batters.bat1.runs).toBe(0);
    expect(r.state.legalBalls).toBe(1);
    expect(r.state.bowlers.bowl1.runs).toBe(0);
    expect(r.ball.extraType).toBe('legbye');
  });

  it('E3 bye adds runs as extras, not to batter, and counts as a legal ball', () => {
    const r = apply(fresh(), { type: 'bye', runs: 2 });
    expect(r.state.runs).toBe(2);
    expect(r.state.extras.bye).toBe(2);
    expect(r.state.batters.bat1.runs).toBe(0);
    expect(r.state.legalBalls).toBe(1);
    expect(r.state.bowlers.bowl1.runs).toBe(0);
  });

  it('E4 wicket increments wickets, records dismissal and marks batter out', () => {
    const r = apply(fresh(), { type: 'wicket', dismissal: 'bowled' });
    expect(r.state.wickets).toBe(1);
    expect(r.state.batters.bat1.out).toBe(true);
    expect(r.state.batters.bat1.dismissal).toBe('bowled');
    expect(r.state.bowlers.bowl1.wickets).toBe(1);
    expect(r.state.striker).toBe('bat3');
    expect(r.ball.dismissal).toBe('bowled');
  });

  it('E5 run out counts a team wicket but not a bowler wicket', () => {
    const r = apply(fresh(), { type: 'wicket', dismissal: 'runout', runs: 1 });
    expect(r.state.wickets).toBe(1);
    expect(r.state.bowlers.bowl1.wickets).toBe(0);
    expect(r.state.batters.bat1.dismissal).toBe('runout');
    expect(r.state.runs).toBe(1);
  });

  it('E6 overs format and run rate', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(22)).toBe('3.4');
    expect(formatOvers(120)).toBe('20.0');
    expect(runRate(0, 0)).toBe('0.00');
    expect(runRate(10, 6)).toBe('10.00');
    expect(runRate(7, 18)).toBe('2.33');
    const r = apply(fresh(), { type: 'runs', runs: 4 });
    expect(r.ball.score.overs).toBe('0.1');
    expect(r.ball.score.runRate).toBe('24.00');
  });

  it('E7 odd runs swap strike, even runs do not', () => {
    const s = fresh();
    for (const n of [1, 3, 5]) {
      const r = apply(s, { type: 'runs', runs: n });
      expect(r.state.striker).toBe('bat2');
      expect(r.state.nonStriker).toBe('bat1');
    }
    for (const n of [0, 2, 4, 6]) {
      expect(apply(s, { type: 'runs', runs: n }).state.striker).toBe('bat1');
    }
    // wide with 1 run run by batters swaps; plain wide does not
    expect(apply(s, { type: 'wide', runs: 1 }).state.striker).toBe('bat2');
    expect(apply(s, { type: 'wide', runs: 0 }).state.striker).toBe('bat1');
  });

  it('E8 end of over swaps strike (plus odd-run swap) and changes bowler', () => {
    let s = play(fresh(), repeat(dot, 5));
    expect(s.striker).toBe('bat1');
    expect(s.bowler).toBe('bowl1');
    const r = apply(s, dot);
    expect(r.state.striker).toBe('bat2');
    expect(r.state.nonStriker).toBe('bat1');
    expect(r.state.bowler).not.toBe('bowl1');
    expect(r.state.bowler).toBe('bowl2');
    expect(r.state.overBalls).toEqual([]);
    // odd run on last ball: both swaps cancel
    const r2 = apply(s, { type: 'runs', runs: 1 });
    expect(r2.state.striker).toBe('bat1');
    // wide on the 6th delivery does not end the over
    const r3 = apply(s, { type: 'wide', runs: 0 });
    expect(r3.state.bowler).toBe('bowl1');
    expect(r3.state.legalBalls).toBe(5);
  });

  it('E9 4-over cap and no consecutive overs by same bowler', () => {
    // full innings with 5 bowlers: every bowler bowls exactly 4 overs, never consecutively
    let s = fresh();
    const order = [];
    for (let over = 0; over < 20; over++) {
      order.push(s.bowler);
      s = play(s, repeat(dot, 6));
    }
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1]);
    for (const b of bowlers()) expect(s.bowlers[b].legalBalls).toBe(24);
    expect(s.status).toBe('ended');

    // capped bowler is skipped
    const capped = fresh();
    capped.bowlers.bowl2.legalBalls = 24;
    const r = apply(play(capped, repeat(dot, 5)), dot);
    expect(r.state.bowler).toBe('bowl3');
    expect(selectBowler({ ...capped, prevOverBowler: 'bowl1' })).toEqual({ ok: true, bowler: 'bowl3' });
  });

  it('E10 innings ends on 10 wickets, 20 overs and chase target exceeded', () => {
    // 10 wickets
    let s = fresh();
    for (let i = 0; i < 10; i++) s = apply(s, { type: 'wicket', dismissal: 'caught' }).state;
    expect(s.wickets).toBe(10);
    expect(s.status).toBe('ended');
    const after = applyBall(s, dot);
    expect(after.ok).toBe(false);
    expect(after.error.reason).toBe('INNINGS_ENDED');
    expect(after.state).toBe(s);

    // 20 overs
    let t = fresh();
    for (let i = 0; i < 20; i++) t = play(t, repeat(dot, 6));
    expect(t.legalBalls).toBe(120);
    expect(t.status).toBe('ended');

    // chase: equal to target is not ended, exceeding it is
    const c = fresh({ innings: 2, target: 5 });
    const eq = play(c, [{ type: 'runs', runs: 4 }, { type: 'runs', runs: 1 }]);
    expect(eq.runs).toBe(5);
    expect(eq.status).toBe('live');
    const won = apply(eq, { type: 'runs', runs: 1 }).state;
    expect(won.status).toBe('ended');
    expect(applyBall(won, dot).ok).toBe(false);
    // first innings with a target-like score never ends early
    expect(play(fresh({ innings: 1, target: 5 }), [{ type: 'runs', runs: 6 }]).status).toBe('live');
  });

  it('E10 invalid outcomes return an error and the same input state', () => {
    const s = fresh();
    const bad = [
      null,
      'six',
      { type: 'six' },
      { type: 'runs', runs: 7 },
      { type: 'runs', runs: -1 },
      { type: 'runs', runs: 1.5 },
      { type: 'bye', runs: 0 },
      { type: 'wicket', dismissal: 'nope' },
    ];
    for (const o of bad) {
      const r = applyBall(s, o);
      expect(r.ok).toBe(false);
      expect(r.error.reason).toBeTruthy();
      expect(r.state).toBe(s);
    }
    expect(applyBall(s, { type: 'runs', runs: 7 }).error.reason).toBe('INVALID_RUNS');
    expect(applyBall(s, { type: 'six' }).error.reason).toBe('UNKNOWN_TYPE');
  });

  it('E10 no eligible bowler returns NO_BOWLER_AVAILABLE and the same input state', () => {
    const s = createInningsState({ battingOrder: batters(), bowlerIds: ['only'] });
    const s5 = play(s, repeat(dot, 5));
    const r = applyBall(s5, dot);
    expect(r.ok).toBe(false);
    expect(r.error.reason).toBe('NO_BOWLER_AVAILABLE');
    expect(r.state).toBe(s5);
    expect(s5.legalBalls).toBe(5);
  });

  it('E1-E10 applyBall is pure: input not mutated, identical inputs give equal results', () => {
    const s = fresh();
    const snapshot = structuredClone(s);
    const a = applyBall(s, { type: 'runs', runs: 3 });
    const b = applyBall(s, { type: 'runs', runs: 3 });
    expect(s).toEqual(snapshot);
    expect(a).toEqual(b);
  });
});
