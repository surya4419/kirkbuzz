import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { formatOvers, runRate } from '../../server/src/engine/format.js';
import { createAskService } from '../../server/src/services/ask.js';
import { INTENT_NAMES, parseIntent } from '../../server/src/ai/ask/intents.js';
import { runQuery, toEvidence } from '../../server/src/ai/ask/queries.js';
import { createSlidingLimiter } from '../../server/src/lib/limiter.js';
import { arbOutcome, makeInningsState, BATTER_IDS, BOWLER_IDS } from './generators.js';
import { toBallRecord } from '../../server/src/sim/record.js';

const MATCH = 'm1';
const MARKER = 'ZXQ_GEMINI_TEXT_ZXQ';
const nameOf = (id) => `Pl${id} Sur${id}`;
const SQUAD = [...BATTER_IDS, ...BOWLER_IDS].map((id) => ({ _id: id, name: nameOf(id) }));
const players = { listForMatch: async () => SQUAD };
const NAMES = new Map(SQUAD.map((p) => [p._id, p.name]));

/** In-memory ball source: find(filter).sort(spec).limit(n).lean(), equality filters only. */
function fakeSource(rows) {
  const calls = { n: 0 };
  return {
    calls,
    find(filter) {
      calls.n += 1;
      let out = rows.filter((r) => Object.entries(filter).every(([k, v]) => r[k] === v));
      const api = {
        sort(spec) {
          const [[k, dir]] = Object.entries(spec);
          out = [...out].sort((a, b) => (a[k] - b[k]) * dir);
          return api;
        },
        limit(n) {
          out = out.slice(0, n);
          return api;
        },
        async lean() {
          return out.map((r) => structuredClone(r));
        },
      };
      return api;
    },
  };
}

function play(state, outcomes) {
  let s = state;
  const balls = [];
  for (const o of outcomes) {
    const r = applyBall(s, o);
    if (r.ok) {
      s = r.state;
      balls.push(r.ball);
    }
  }
  return { state: s, balls };
}

/** Builds stored rows: optional older cycle, then current cycle with 1 or 2 innings. */
function buildHistory({ old, inn1, inn2, twoInnings }) {
  const rows = [];
  let seq = 0;
  // Stored rows are exactly what the simulator writes: engine ball -> toBallRecord.
  const push = (balls, cycle) =>
    balls.forEach((b) => {
      seq += 1;
      rows.push(toBallRecord({ matchId: MATCH, seq, cycle, ball: b, names: NAMES, timestamp: 1_700_000_000_000 + seq }));
    });
  push(play(makeInningsState({ innings: 1 }), old).balls, 1);
  const first = play(makeInningsState({ innings: 1 }), inn1);
  push(first.balls, 2);
  const states = [first.state];
  if (twoInnings) {
    const second = play(makeInningsState({ innings: 2, target: first.state.runs }), inn2);
    push(second.balls, 2);
    states.push(second.state);
  }
  return { rows, states };
}

const arbOutcomes = (max) => fc.array(arbOutcome, { maxLength: max });
const arbHistory = fc.record({
  old: arbOutcomes(40),
  inn1: arbOutcomes(130),
  inn2: arbOutcomes(130),
  twoInnings: fc.boolean(),
});

const arbIntentSpec = fc.oneof(
  fc.constantFrom('CURRENT_SCORE', 'RUN_RATE', 'LAST_WICKET', 'EXTRAS_TOTAL', 'LAST_OVER').map((intent) => ({ intent })),
  fc.record({ intent: fc.constantFrom('TOP_SCORER', 'BEST_BOWLER'), innings: fc.constantFrom(undefined, 1, 2) }),
  fc.record({ intent: fc.constant('BOUNDARY_COUNT'), type: fc.constantFrom('four', 'six', 'both') }),
  fc.record({
    intent: fc.constantFrom('PLAYER_RUNS', 'PLAYER_WICKETS'),
    playerId: fc.constantFrom(...BATTER_IDS, ...BOWLER_IDS),
  }),
);

const latest = (list) => list[list.length - 1];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const last50 = (seqs) => toEvidence(seqs);

function askService(source, geminiText) {
  const gemini = { generate: async () => ({ ok: true, text: geminiText }) };
  const limiter = createSlidingLimiter({ limit: 1e9, windowMs: 60_000 });
  return createAskService({ source, players, gemini, limiter });
}

function geminiTextFor(spec) {
  const params = {};
  if (spec.innings !== undefined) params.innings = spec.innings;
  if (spec.type) params.type = spec.type;
  if (spec.playerId) params.playerName = nameOf(spec.playerId);
  return JSON.stringify({ intent: spec.intent, params, note: MARKER });
}

const questionFor = (spec) => (spec.playerId ? `zzz ${nameOf(spec.playerId)}` : 'zzz');

/** Reference computation, independent of queries.js: expected sentence and evidence. */
function reference(spec, cur) {
  const latest = cur[cur.length - 1];
  const seqsOf = (list) => list.map((b) => b.seq);
  const inn = spec.innings ?? latest.innings;
  const sumBy = (list, key, val) => {
    const m = new Map();
    for (const b of list) if (val(b) > 0) m.set(b[key], (m.get(b[key]) ?? 0) + val(b));
    return m;
  };
  const top = (m) => {
    if (m.size === 0) return null;
    const max = Math.max(...m.values());
    const id = [...m].filter(([, v]) => v === max).map(([k]) => k).sort()[0];
    return { id, n: max };
  };
  const bowlerWicket = (b) => b.wicket && b.dismissal.type !== 'runout';
  switch (spec.intent) {
    case 'CURRENT_SCORE': {
      const t = latest.score.target != null ? ` Target is ${latest.score.target}.` : '';
      return {
        text: `Innings ${latest.innings}: ${latest.score.runs}/${latest.score.wickets} after ${latest.score.overs} overs.${t}`,
        evidence: [latest.seq],
      };
    }
    case 'RUN_RATE':
      return {
        text: `The run rate is ${Number(latest.score.runRate).toFixed(2)} after ${latest.score.overs} overs in innings ${latest.innings}.`,
        evidence: [latest.seq],
      };
    case 'LAST_WICKET': {
      const w = [...cur].reverse().find((b) => b.wicket);
      if (!w) return { text: 'No wicket has fallen yet.', evidence: [] };
      return {
        text: `${nameOf(w.batterId)} was out (${w.dismissal.type}) bowled by ${nameOf(w.bowlerId)} at ${w.score.runs}/${w.score.wickets} in over ${w.over}.`,
        evidence: [w.seq],
      };
    }
    case 'TOP_SCORER': {
      const list = cur.filter((b) => b.innings === inn);
      const t = top(sumBy(list, 'batterId', (b) => b.runs));
      if (!t) return { text: `No runs have been scored yet in innings ${inn}.`, evidence: [] };
      return {
        text: `The top scorer in innings ${inn} is ${nameOf(t.id)} with ${plural(t.n, 'run', 'runs')}.`,
        evidence: last50(seqsOf(list.filter((b) => b.batterId === t.id && b.runs > 0))),
      };
    }
    case 'PLAYER_RUNS': {
      const list = cur.filter((b) => b.batterId === spec.playerId);
      const runs = list.reduce((s, b) => s + b.runs, 0);
      // A batter faces every delivery except a wide (a no ball is faced).
      const faced = list.filter((b) => b.extraType !== 'wide').length;
      return {
        text: `${nameOf(spec.playerId)} has scored ${plural(runs, 'run', 'runs')} from ${plural(faced, 'ball', 'balls')}.`,
        evidence: last50(seqsOf(list)),
      };
    }
    case 'PLAYER_WICKETS': {
      const list = cur.filter((b) => b.bowlerId === spec.playerId && bowlerWicket(b));
      return {
        text: `${nameOf(spec.playerId)} has taken ${plural(list.length, 'wicket', 'wickets')}.`,
        evidence: last50(seqsOf(list)),
      };
    }
    case 'BEST_BOWLER': {
      const list = cur.filter((b) => b.innings === inn && bowlerWicket(b));
      const t = top(sumBy(list, 'bowlerId', () => 1));
      if (!t) return { text: `No wickets have fallen yet in innings ${inn}.`, evidence: [] };
      return {
        text: `The best bowler in innings ${inn} is ${nameOf(t.id)} with ${plural(t.n, 'wicket', 'wickets')}.`,
        evidence: last50(seqsOf(list.filter((b) => b.bowlerId === t.id))),
      };
    }
    case 'BOUNDARY_COUNT': {
      // Off the bat: plain deliveries and no balls.
      const hit = (b) =>
        (!b.extraType || b.extraType === 'noball') && (spec.type === 'four' ? b.runs === 4 : spec.type === 'six' ? b.runs === 6 : b.runs === 4 || b.runs === 6);
      const list = cur.filter(hit);
      const label = { four: 'fours', six: 'sixes', both: 'boundaries (fours and sixes)' }[spec.type];
      return { text: `There have been ${list.length} ${label} in this match.`, evidence: last50(seqsOf(list)) };
    }
    case 'EXTRAS_TOTAL': {
      const list = cur.filter((b) => b.extraType);
      const total = list.reduce((s, b) => s + b.extras, 0);
      return { text: `Extras total ${plural(total, 'run', 'runs')} in this match.`, evidence: last50(seqsOf(list)) };
    }
    case 'LAST_OVER': {
      const list = cur.filter((b) => b.innings === latest.innings);
      const done = list.filter((b) => b.legal && b.ball === 6).map((b) => b.over);
      if (done.length === 0) return { text: 'No over has been completed yet.', evidence: [] };
      const over = Math.max(...done);
      const ob = list.filter((b) => b.over === over);
      const runs = ob.reduce((s, b) => s + b.totalRuns, 0);
      const wk = ob.filter((b) => b.wicket).length;
      return {
        text: `Over ${over} went for ${plural(runs, 'run', 'runs')} with ${plural(wk, 'wicket', 'wickets')}.`,
        evidence: last50(seqsOf(ob)),
      };
    }
    default:
      throw new Error('unknown intent');
  }
}

describe('Property 31: Ask validation, grounding and evidence', () => {
  it('Property 31: grounded answers match a reference computation and evidence is sorted, unique, <= 50 and relevant', async () => {
    await fc.assert(
      fc.asyncProperty(arbHistory, arbIntentSpec, async (hist, spec) => {
        const { rows, states } = buildHistory(hist);
        const source = fakeSource(rows);
        const svc = askService(source, geminiTextFor(spec));
        const res = await svc.ask({ userId: 'u', matchId: MATCH, question: questionFor(spec) });

        const curCycle = rows.length ? rows[rows.length - 1].cycle : null;
        const cur = rows.filter((r) => r.cycle === curCycle);
        expect(Object.keys(res).sort()).toEqual(['answer', 'evidence', 'grounded']);
        expect(res.answer).not.toContain(MARKER);

        if (cur.length === 0) {
          expect(res.grounded).toBe(false);
          expect(res.evidence).toEqual([]);
          return;
        }
        const ref = reference(spec, cur);
        expect(res.answer).toBe(ref.text);
        expect(res.evidence).toEqual(ref.evidence);
        expect(res.evidence.length).toBeLessThanOrEqual(50);
        expect(new Set(res.evidence).size).toBe(res.evidence.length);
        expect(res.evidence).toEqual([...res.evidence].sort((a, b) => a - b));
        const curSeqs = new Set(cur.map((r) => r.seq));
        for (const s of res.evidence) expect(curSeqs.has(s)).toBe(true);
        if (ref.evidence.length > 0) expect(res.grounded).toBe(true);

        // Cross-check score numbers against the engine's final innings state.
        // The latest stored ball's innings decides which state to compare (an empty 2nd innings stores no balls).
        const fin = states[latest(cur).innings - 1];
        if (curCycle !== 2) return;
        if (spec.intent === 'CURRENT_SCORE' && cur.length > 0) {
          expect(res.answer).toContain(`${fin.runs}/${fin.wickets} after ${formatOvers(fin.legalBalls)} overs`);
        }
        if (spec.intent === 'RUN_RATE') {
          expect(res.answer).toContain(`${runRate(fin.runs, fin.legalBalls)} after`);
        }
      }),
      { numRuns: 100 },
    );
  });

  const arbBadGeminiText = fc.oneof(
    fc.jsonValue().filter((v) => !(v && typeof v === 'object' && INTENT_NAMES.includes(v.intent))).map((v) => JSON.stringify(v)),
    fc.string({ minLength: 1 }).filter((s) => !INTENT_NAMES.includes(s.trim())).map((s) => JSON.stringify({ intent: s, params: {} })),
    fc.constantFrom('NONE', 'DROP_TABLE', 'current_score').map((s) => JSON.stringify({ intent: s, params: {}, note: MARKER })),
    fc.constantFrom('TOP_SCORER', 'BEST_BOWLER').chain((intent) =>
      fc.constantFrom(0, 3, '1', -1, 1.5, null).map((innings) => JSON.stringify({ intent, params: { innings } })),
    ),
    fc.constantFrom('x', 'fours', 5, null).map((type) => JSON.stringify({ intent: 'BOUNDARY_COUNT', params: { type } })),
    // Invented playerIds: name text matches no squad player, playerId field is ignored.
    fc
      .tuple(fc.constantFrom('PLAYER_RUNS', 'PLAYER_WICKETS'), fc.stringMatching(/^[a-z]{3,8}$/), fc.string())
      .map(([intent, nm, pid]) => JSON.stringify({ intent, params: { playerName: `qq${nm}`, playerId: pid || 'b1' } })),
    fc.constantFrom('', 'not json', '{', 'null', '[]').map((s) => s),
  );

  it('Property 31: any Gemini output that is not a valid Intent is refused with no query, grounded false, empty evidence', async () => {
    await fc.assert(
      fc.asyncProperty(arbHistory, arbBadGeminiText, async (hist, text) => {
        const { rows } = buildHistory(hist);
        const source = fakeSource(rows);
        const svc = askService(source, text);
        const res = await svc.ask({ userId: 'u', matchId: MATCH, question: 'zzz' });
        expect(source.calls.n).toBe(0);
        expect(res.grounded).toBe(false);
        expect(res.evidence).toEqual([]);
        // Either refusal: unsupported (lists the intents) or an invented player ("... is not playing in this match.").
        expect(res.answer).toMatch(/(^|\. )I can only answer from this match's ball-by-ball data\./);
        expect(res.answer).not.toContain(MARKER);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 31: parseIntent rejects unknown names, extra keys and wrong param types', async () => {
    const arbJunk = fc.oneof(
      fc.jsonValue().filter((v) => !(v && typeof v === 'object' && INTENT_NAMES.includes(v.intent))),
      fc.record({ intent: fc.string().filter((s) => !INTENT_NAMES.includes(s)) }),
      fc.record({ intent: fc.constantFrom(...INTENT_NAMES), extra: fc.anything() }),
      fc.record({ intent: fc.constantFrom('PLAYER_RUNS', 'PLAYER_WICKETS') }),
      fc.record({ intent: fc.constantFrom('PLAYER_RUNS', 'PLAYER_WICKETS'), playerId: fc.oneof(fc.integer(), fc.constant('')) }),
      fc.record({ intent: fc.constant('BOUNDARY_COUNT'), type: fc.string().filter((s) => !['four', 'six', 'both'].includes(s)) }),
    );
    await fc.assert(
      fc.property(arbJunk, (v) => {
        expect(parseIntent(v)).toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('Property 31: runQuery evidence is sorted, unique, capped at 50 and refusals/no-data are ungrounded', async () => {
    await fc.assert(
      fc.asyncProperty(arbHistory, arbIntentSpec, async (hist, spec) => {
        const { rows } = buildHistory(hist);
        const facts = await runQuery(fakeSource(rows), spec, { matchId: MATCH });
        expect(facts.evidence.length).toBeLessThanOrEqual(50);
        expect(new Set(facts.evidence).size).toBe(facts.evidence.length);
        expect(facts.evidence).toEqual([...facts.evidence].sort((a, b) => a - b));
        if (rows.length === 0) expect(facts).toEqual({ empty: true, evidence: [] });
      }),
      { numRuns: 100 },
    );
  });

  it('Property 31: forecast questions are refused without querying', async () => {
    const source = fakeSource([]);
    const svc = askService(source, JSON.stringify({ intent: 'CURRENT_SCORE', params: {} }));
    const res = await svc.ask({ userId: 'u', matchId: MATCH, question: 'Who will win this match?' });
    expect(source.calls.n).toBe(0);
    expect(res.grounded).toBe(false);
    expect(res.evidence).toEqual([]);
  });
});
