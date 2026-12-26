/**
 * Innings summary (Req 14, G2). Every numeric figure comes from stored balls.
 * Gemini may phrase the summary, but its reply is accepted only when every
 * figure it contains appears in the stored data; otherwise the template is used.
 */
import { formatOvers } from '../engine/format.js';
import { dismissalType } from '../sim/record.js';

export const SUMMARY_UNAVAILABLE = 'SUMMARY_UNAVAILABLE';
/** Below the 2 s fallback budget (Req 14.4); passed explicitly because there is no 'summary' default. */
export const SUMMARY_TIMEOUT_MS = 1800;

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

/**
 * Build inningsData from the stored balls of one cycle + innings.
 * Returns null when the balls are missing or unreadable.
 * @param {object[]} balls stored ball records
 * @param {{ cycle: number, innings: number, names?: Map<string,string> }} opts
 */
export function buildInningsData(balls, { cycle, innings, names = new Map() } = {}) {
  try {
    if (!Array.isArray(balls)) return null;
    const rows = balls
      .filter((b) => b && (b.cycle ?? 1) === cycle && b.innings === innings)
      .sort((a, b) => a.seq - b.seq);
    if (rows.length === 0) return null;
    const batters = new Map();
    const bowlers = new Map();
    let fours = 0;
    let sixes = 0;
    let extras = 0;
    for (const b of rows) {
      const batterId = b.batterId ?? b.batter;
      const bowlerId = b.bowlerId ?? b.bowler;
      if (!isNum(b.score?.runs) || !isNum(b.score?.wickets) || !batterId || !bowlerId) return null;
      const runs = b.runs ?? 0;
      const ex = b.extras ?? 0;
      if (!isNum(runs) || !isNum(ex)) return null;
      extras += ex;
      const bt = batters.get(batterId) ?? { id: batterId, runs: 0, balls: 0 };
      bt.runs += runs;
      if (b.extraType !== 'wide') bt.balls += 1;
      batters.set(batterId, bt);
      if ((!b.extraType || b.extraType === 'noball') && !b.wicket) {
        if (runs === 4) fours += 1;
        if (runs === 6) sixes += 1;
      }
      const bw = bowlers.get(bowlerId) ?? { id: bowlerId, legalBalls: 0, runs: 0, wickets: 0 };
      if (b.legal) bw.legalBalls += 1;
      bw.runs += b.extraType === 'bye' || b.extraType === 'legbye' ? 0 : (b.totalRuns ?? runs + ex);
      if (b.wicket && dismissalType(b) !== 'runout') bw.wickets += 1;
      bowlers.set(bowlerId, bw);
    }
    const last = rows[rows.length - 1];
    // Never publish a raw id (it may contain digits that look like figures); use a neutral label.
    const nameOf = (id, fallback) => {
      const n = names.get(id);
      return typeof n === 'string' && n.trim() !== '' ? n : fallback;
    };
    const top = [...batters.values()].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
    const best = [...bowlers.values()].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
    const legalTotal = rows.filter((b) => b.legal).length;
    return {
      cycle,
      innings,
      total: last.score.runs,
      wickets: last.score.wickets,
      overs: last.score.overs ?? formatOvers(legalTotal),
      topScorer: { name: nameOf(top.id, 'a batter'), runs: top.runs, balls: top.balls },
      bestBowler: {
        name: nameOf(best.id, 'a bowler'),
        wickets: best.wickets,
        runs: best.runs,
        overs: formatOvers(best.legalBalls),
      },
      boundaries: fours + sixes,
      fours,
      sixes,
      extras,
    };
  } catch {
    return null;
  }
}

const num = (s) => Number(s);

/** The set of figures that may appear in a summary of this innings. */
export function storedFigures(d) {
  const figs = [
    d.innings, d.total, d.wickets, num(d.overs),
    d.topScorer?.runs, d.topScorer?.balls,
    d.bestBowler?.wickets, d.bestBowler?.runs, num(d.bestBowler?.overs),
    d.boundaries, d.fours, d.sixes, d.extras,
  ];
  return new Set(figs.filter(isNum));
}

/** All numeric figures in a text, in order of appearance. */
export function extractFigures(text) {
  return (String(text ?? '').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

const textOf = (summary) =>
  typeof summary === 'string' ? summary : [summary?.text, ...(summary?.highlights ?? [])].filter(Boolean).join(' ');

/** True only when the summary has exactly 3 highlights and every figure is in the stored data. */
export function validateSummary(summary, inningsData) {
  try {
    if (!summary || !inningsData) return false;
    if (!Array.isArray(summary.highlights) || summary.highlights.length !== 3) return false;
    if (summary.highlights.some((h) => typeof h !== 'string' || h.trim() === '')) return false;
    const allowed = storedFigures(inningsData);
    return extractFigures(textOf({ highlights: summary.highlights })).every((f) => allowed.has(f));
  } catch {
    return false;
  }
}

/** Exactly 3 highlights, figures only from stored data. */
export function buildTemplateSummary(d) {
  const t = d.topScorer;
  const b = d.bestBowler;
  return {
    highlights: [
      `Innings ${d.innings} finished on ${d.total}/${d.wickets} after ${d.overs} overs.`,
      `${t.name.charAt(0).toUpperCase()}${t.name.slice(1)} top-scored with ${t.runs} off ${t.balls} balls; ${b.name} took ${b.wickets}/${b.runs} in ${b.overs} overs.`,
      `The innings had ${d.boundaries} boundaries (${d.fours} fours, ${d.sixes} sixes) and ${d.extras} extras.`,
    ],
  };
}

export function buildSummaryPrompt(d) {
  const facts = JSON.stringify({
    innings: d.innings, total: d.total, wickets: d.wickets, overs: d.overs,
    topScorer: d.topScorer, bestBowler: d.bestBowler,
    boundaries: d.boundaries, fours: d.fours, sixes: d.sixes, extras: d.extras,
  });
  return [
    'Summarise this cricket innings in exactly 3 short lines, one highlight per line, no bullets or numbering.',
    'Use only the facts below. Do not add, round or compute any other number.',
    `Facts: ${facts}`,
  ].join('\n');
}

/** Parse a Gemini reply into 3 highlights, or null. */
export function parseHighlights(text) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*\u2022]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
  return lines.length === 3 ? lines : null;
}

/**
 * Summary service. Reads stored balls, builds the summary and publishes it.
 * `handleInningsEnd` never throws; it resolves { ok, summary } or { ok:false, error }.
 */
export function createSummaryService({
  store,
  gemini = null,
  presence = null,
  broadcastMessage = () => {},
  names = new Map(),
  onError = (err) => console.error('[summary]', err),
  ballWindow = 500,
} = {}) {
  const latest = new Map(); // matchId -> latest published summary message
  const kept = new Map(); // matchId -> Map("cycle:innings" -> summary), newest cycles only
  const KEEP = 6;
  function keep(message) {
    const id = String(message.matchId);
    const m = kept.get(id) ?? new Map();
    m.set(`${message.cycle}:${message.innings}`, message);
    const ordered = [...m.values()].sort((a, b) => b.cycle - a.cycle || b.innings - a.innings).slice(0, KEEP);
    kept.set(id, new Map(ordered.map((x) => [`${x.cycle}:${x.innings}`, x])));
    const top = ordered[0];
    if (top) latest.set(id, top);
  }

  /** A template summary built from the stored balls (no AI call), or null. */
  async function fromStore(matchId, cycle, innings) {
    try {
      const data = buildInningsData(await store.lastBalls(matchId, ballWindow), { cycle, innings, names });
      if (!data) return null;
      const highlights = buildTemplateSummary(data).highlights;
      return { type: 'summary', matchId, cycle, innings, text: highlights.join(' '), highlights, source: 'template' };
    } catch (err) {
      onError(err);
      return null;
    }
  }

  /**
   * Summaries for a match, newest first. `ended` lists the innings of `cycle` that have finished;
   * any of them without a kept summary (e.g. after a restart) is rebuilt from the stored balls.
   */
  async function list(matchId, { cycle = null, ended = [] } = {}) {
    const id = String(matchId);
    for (const innings of ended) {
      if (cycle == null || kept.get(id)?.has(`${cycle}:${innings}`)) continue;
      const s = await fromStore(id, cycle, innings);
      if (s) keep(s);
    }
    return [...(kept.get(id)?.values() ?? [])].sort((a, b) => b.cycle - a.cycle || b.innings - a.innings);
  }

  async function handleInningsEnd({ matchId, cycle, innings }) {
    let data = null;
    try {
      const balls = await store.lastBalls(matchId, ballWindow);
      data = buildInningsData(balls, { cycle, innings, names });
    } catch (err) {
      onError(err);
    }
    if (!data) return { ok: false, error: SUMMARY_UNAVAILABLE };

    let highlights = null;
    let source = 'template';
    if (gemini && presence?.someoneWatching?.() === true) {
      try {
        const r = await gemini.generate({ purpose: 'summary', prompt: buildSummaryPrompt(data), timeoutMs: SUMMARY_TIMEOUT_MS });
        const parsed = r?.ok ? parseHighlights(r.text) : null;
        if (parsed && validateSummary({ highlights: parsed }, data)) {
          highlights = parsed;
          source = 'gemini';
        }
      } catch (err) {
        onError(err);
      }
    }
    highlights ??= buildTemplateSummary(data).highlights;

    const message = {
      type: 'summary',
      matchId,
      cycle,
      innings,
      text: highlights.join(' '),
      highlights,
      source,
    };
    keep(message);
    try {
      broadcastMessage(matchId, message);
    } catch (err) {
      onError(err);
    }
    return { ok: true, summary: message };
  }

  /** Simulator hooks: detect an innings-ending ball and fire-and-forget (outside the critical path). */
  const hooks = {
    afterBall({ matchId, record, state, cycle }) {
      if (state?.status !== 'ended') return;
      handleInningsEnd({ matchId, cycle, innings: record.innings }).catch((err) => onError(err));
    },
  };

  /** Keep a summary made by another instance (received over Redis), so GET /summary works everywhere. */
  const remember = (message) => {
    if (message?.type === 'summary' && message.matchId) keep(message);
  };
  return { handleInningsEnd, hooks, remember, list, latest: (matchId) => latest.get(matchId) ?? null };
}
