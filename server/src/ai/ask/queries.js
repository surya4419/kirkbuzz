// One query per Intent against the balls collection (Req 13.5). Scope: the
// match's current cycle (the newest ball's cycle unless `cycle` is passed).
// `source` is injectable: anything with find(filter).sort(spec).limit(n).lean().
// Filters used are equality only ({ matchId, cycle }); the rest is computed here.
import { Ball } from '../../models/index.js';
import { dismissalType } from '../../sim/record.js';

const bowlerWicket = (b) => b.wicket && dismissalType(b) !== 'runout';
// A ball the batter faced: everything except a wide.
const faced = (b) => b.extraType !== 'wide';

export const EVIDENCE_CAP = 50;
const FETCH_LIMIT = 2000;

/** Sorted ascending, unique, capped at the latest 50. */
export function toEvidence(seqs) {
  const uniq = [...new Set(seqs)].sort((a, b) => a - b);
  return uniq.length > EVIDENCE_CAP ? uniq.slice(uniq.length - EVIDENCE_CAP) : uniq;
}

const isBoundary = (b, type) => {
  // Off the bat only: a no ball can still be hit for four or six; byes and wides cannot.
  if (b.extraType && b.extraType !== 'noball') return false;
  if (type === 'four') return b.runs === 4;
  if (type === 'six') return b.runs === 6;
  return b.runs === 4 || b.runs === 6;
};

function tally(balls, keyOf, valueOf) {
  const m = new Map();
  for (const b of balls) {
    const k = keyOf(b);
    if (!k) continue;
    const v = valueOf(b);
    if (!v) continue;
    m.set(k, (m.get(k) ?? 0) + v);
  }
  return m;
}

function best(map) {
  let id = null;
  let n = 0;
  for (const [k, v] of map) {
    // Ties: lowest id for a deterministic answer.
    if (v > n || (v === n && id !== null && k < id)) {
      id = k;
      n = v;
    }
  }
  return id === null ? null : { id, n };
}

/**
 * runQuery(source, intent, { matchId, cycle? }) ->
 *   { empty: true } when no ball exists, else { empty: false, evidence, ...facts }
 */
export async function runQuery(source, intent, { matchId, cycle } = {}) {
  const filter = { matchId };
  if (cycle != null) filter.cycle = cycle;
  const rows = await source.find(filter).sort({ seq: -1 }).limit(FETCH_LIMIT).lean();
  if (!rows || rows.length === 0) return { empty: true, evidence: [] };

  const curCycle = cycle ?? rows[0].cycle;
  const balls = rows.filter((b) => curCycle == null || b.cycle === curCycle).sort((a, b) => a.seq - b.seq);
  if (balls.length === 0) return { empty: true, evidence: [] };
  const latest = balls[balls.length - 1];
  const inn = (i) => i ?? latest.innings;
  const seqs = (list) => toEvidence(list.map((b) => b.seq));

  switch (intent.intent) {
    case 'CURRENT_SCORE':
    case 'RUN_RATE':
      return {
        empty: false,
        innings: latest.innings,
        score: latest.score,
        evidence: [latest.seq],
      };
    case 'LAST_WICKET': {
      const w = [...balls].reverse().find((b) => b.wicket);
      if (!w) return { empty: false, found: false, evidence: [] };
      return {
        empty: false,
        found: true,
        batter: w.batterId,
        bowler: w.bowlerId,
        dismissal: dismissalType(w),
        score: w.score,
        over: w.over,
        ball: w.ball,
        evidence: [w.seq],
      };
    }
    case 'TOP_SCORER': {
      const innings = inn(intent.innings);
      const list = balls.filter((b) => b.innings === innings);
      const top = best(tally(list, (b) => b.batterId, (b) => b.runs));
      if (!top) return { empty: false, found: false, innings, evidence: [] };
      return {
        empty: false,
        found: true,
        innings,
        playerId: top.id,
        runs: top.n,
        evidence: seqs(list.filter((b) => b.batterId === top.id && b.runs > 0)),
      };
    }
    case 'PLAYER_RUNS': {
      const list = balls.filter((b) => b.batterId === intent.playerId);
      return {
        empty: false,
        playerId: intent.playerId,
        runs: list.reduce((s, b) => s + (b.runs || 0), 0),
        balls: list.filter(faced).length,
        evidence: seqs(list),
      };
    }
    case 'PLAYER_WICKETS': {
      const list = balls.filter((b) => b.bowlerId === intent.playerId && bowlerWicket(b));
      return { empty: false, playerId: intent.playerId, wickets: list.length, evidence: seqs(list) };
    }
    case 'BEST_BOWLER': {
      const innings = inn(intent.innings);
      const list = balls.filter((b) => b.innings === innings && bowlerWicket(b));
      const top = best(tally(list, (b) => b.bowlerId, () => 1));
      if (!top) return { empty: false, found: false, innings, evidence: [] };
      return {
        empty: false,
        found: true,
        innings,
        playerId: top.id,
        wickets: top.n,
        evidence: seqs(list.filter((b) => b.bowlerId === top.id)),
      };
    }
    case 'BOUNDARY_COUNT': {
      const list = balls.filter((b) => isBoundary(b, intent.type));
      return { empty: false, type: intent.type, count: list.length, evidence: seqs(list) };
    }
    case 'EXTRAS_TOTAL': {
      const list = balls.filter((b) => b.extraType);
      return {
        empty: false,
        total: list.reduce((s, b) => s + (b.extras || 0), 0),
        evidence: seqs(list),
      };
    }
    case 'PLAYER_BOUNDARIES': {
      const list = balls.filter((b) => b.batterId === intent.playerId && isBoundary(b, intent.type));
      return { empty: false, playerId: intent.playerId, type: intent.type, count: list.length, evidence: seqs(list) };
    }
    case 'BOWLER_FIGURES': {
      const list = balls.filter((b) => b.bowlerId === intent.playerId);
      const legal = list.filter((b) => b.legal).length;
      const runs = list.reduce((s, b) => s + (b.extraType === 'bye' || b.extraType === 'legbye' ? 0 : b.totalRuns || 0), 0);
      const wickets = list.filter(bowlerWicket).length;
      return {
        empty: false,
        playerId: intent.playerId,
        overs: `${Math.floor(legal / 6)}.${legal % 6}`,
        runs,
        wickets,
        bowled: legal > 0 || list.length > 0,
        evidence: seqs(list),
      };
    }
    case 'REQUIRED_RATE': {
      const target = latest.score?.target;
      if (latest.innings !== 2 || target == null) return { empty: false, chasing: false, evidence: [latest.seq] };
      const [o, b] = String(latest.score.overs).split('.').map(Number);
      const ballsLeft = Math.max(0, 120 - (o * 6 + (b || 0)));
      const need = Math.max(0, target - latest.score.runs);
      return {
        empty: false,
        chasing: true,
        need,
        ballsLeft,
        rate: ballsLeft > 0 ? Math.round((need * 600) / ballsLeft) / 100 : null,
        evidence: [latest.seq],
      };
    }
    case 'PARTNERSHIP': {
      const list = balls.filter((b) => b.innings === latest.innings);
      let start = 0;
      list.forEach((b, i) => {
        if (b.wicket) start = i + 1;
      });
      const stand = list.slice(start);
      if (latest.wicket || stand.length === 0) return { empty: false, found: false, evidence: [latest.seq] };
      return {
        empty: false,
        found: true,
        batters: [latest.batterId, latest.nonStrikerId],
        runs: stand.reduce((s, b) => s + (b.totalRuns || 0), 0),
        balls: stand.filter((b) => b.legal).length,
        evidence: seqs(stand),
      };
    }
    case 'LAST_OVER': {
      // Last completed over of the current innings (overs are 1-based).
      const list = balls.filter((b) => b.innings === latest.innings);
      const completed = list.filter((b) => b.legal !== false && b.ball === 6).map((b) => b.over);
      if (completed.length === 0) return { empty: false, found: false, evidence: [] };
      const over = Math.max(...completed);
      const ob = list.filter((b) => b.over === over);
      return {
        empty: false,
        found: true,
        over,
        runs: ob.reduce((s, b) => s + (b.totalRuns || 0), 0),
        wickets: ob.filter((b) => b.wicket).length,
        evidence: seqs(ob),
      };
    }
    default:
      return { empty: true, evidence: [] };
  }
}

export const defaultBallSource = Ball;
