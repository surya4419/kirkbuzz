// Commentary batching and look-ahead (Req 12.3, 12.4, 12.6, 12.7).
// The look-ahead pre-draws upcoming outcomes, so Gemini can describe balls before they are played.
import { applyBall } from '../engine/applyBall.js';
import { newInningsState } from '../sim/roster.js';
import { kindOf } from './templates.js';
import { validateLine } from './validator.js';

export const BATCH_TIMEOUT_MS = 5000;
export const MAX_LINE_LEN = 120;

/** Req 12.3 / 12.4: request after every `batchSize` balls, only while someone watches. */
export function shouldRequestBatch({ ballsSinceLastBatch, batchSize, watching } = {}) {
  if (watching !== true) return false;
  if (!Number.isInteger(batchSize) || batchSize < 1) return false;
  return Number.isInteger(ballsSinceLastBatch) && ballsSinceLastBatch >= batchSize;
}

/**
 * Look-ahead scheduling: request the next batch while the plan still holds at most
 * floor(batchSize / 2) unplayed balls, so lines arrive before their balls are played.
 * Only while someone watches.
 */
export function shouldRequestAhead({ remaining, batchSize, watching } = {}) {
  if (watching !== true) return false;
  if (!Number.isInteger(batchSize) || batchSize < 1) return false;
  return Number.isInteger(remaining) && remaining <= Math.floor(batchSize / 2);
}

const KIND_TEXT = {
  dot: 'dot ball', single: 'single', two: 'two runs', three: 'three runs', four: 'boundary four',
  six: 'six', bowled: 'bowled', caught: 'caught', lbw: 'lbw', stumped: 'stumped',
  hitwicket: 'hit wicket', runout: 'run out', wide: 'wide', noball: 'no ball', bye: 'byes',
};

/**
 * Fold planned outcomes through applyBall on a copy of the state.
 * Stops at the first outcome the engine rejects. An ended innings rolls to the next one.
 * @returns {Array<{ seq, outcome, ball }>}
 */
export function predictBalls(args) {
  return predictFrom(args).balls;
}

/**
 * Like predictBalls, and also returns the state after the last predicted ball
 * so a later batch can continue the plan. Innings 1 rolls into innings 2, and
 * innings 2 rolls into a fresh cycle, as the simulator does.
 * @returns {{ balls: Array<{ seq, outcome, ball }>, state }}
 */
export function predictFrom({ simState, nextSeq, outcomes }) {
  const out = [];
  let state = structuredClone(simState);
  for (let i = 0; i < outcomes.length; i++) {
    if (state.status === 'ended') {
      state = state.innings === 1 ? newInningsState(2, state.runs) : newInningsState(1);
    }
    const r = applyBall(state, outcomes[i]);
    if (!r.ok) break;
    out.push({ seq: nextSeq + i, outcome: outcomes[i], ball: r.ball });
    state = r.state;
  }
  return { balls: out, state };
}

/** Facts only: names, outcome kind, over.ball and running score. */
export function buildPrompt(predicted, names) {
  const nameOf = (id) => (names instanceof Map ? names.get(id) : names?.[id]) ?? 'a player';
  const facts = predicted.map(({ seq, ball }) => {
    const b = ball;
    const score = `${b.score.runs}/${b.score.wickets}`;
    return `seq ${seq}: batter ${nameOf(b.batter)}, bowler ${nameOf(b.bowler)}, outcome ${KIND_TEXT[kindOf(b)] ?? 'dot ball'}, over ${b.over}.${b.ball}, score ${score}`;
  });
  return [
    'You write live cricket commentary in English.',
    'For each delivery below write exactly one short line, under 120 characters.',
    'Rules: no digits, no number words, no invented names. Use only the player names given.',
    'Reply with JSON only: {"lines":[{"seq":<seq>,"text":"<line>"}]}',
    '',
    ...facts,
  ].join('\n');
}

/** Parse a model reply into [{ seq, text }]. Tolerates code fences. Returns null when unusable. */
export function parseBatchResponse(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  let data;
  try {
    data = JSON.parse(s);
  } catch {
    return null;
  }
  const lines = Array.isArray(data) ? data : data?.lines;
  if (!Array.isArray(lines)) return null;
  return lines
    .filter((l) => l && Number.isInteger(l.seq) && typeof l.text === 'string')
    .map((l) => ({ seq: l.seq, text: l.text.trim() }));
}

/**
 * Validate each line on its own; keep valid ones for seqs that were asked for.
 * @returns {Map<number, string>}
 */
export function validateLines(parsed, { squadNames = [], seqs } = {}) {
  const ok = new Map();
  const allowed = seqs ? new Set(seqs) : null;
  for (const { seq, text } of parsed ?? []) {
    if (allowed && !allowed.has(seq)) continue;
    if (validateLine(text, { squadNames, maxLen: MAX_LINE_LEN }).ok) ok.set(seq, text);
  }
  return ok;
}

/**
 * Look-ahead plan. Holds pre-drawn outcomes per seq that the simulator must play,
 * plus pendingLines: Map<seq, line>.
 *
 * @param {object} deps
 * @param {Function} deps.drawOutcome  () => Outcome (the simulator's sampler and rng)
 * @param {{ generate: Function }} [deps.gemini]
 * @param {Map|object} [deps.names]    player id -> full name
 * @param {string[]} [deps.squadNames]
 */
export function createLookAhead({ drawOutcome, gemini, names = {}, squadNames, timeoutMs = BATCH_TIMEOUT_MS } = {}) {
  const planned = new Map(); // seq -> outcome
  const pendingLines = new Map(); // seq -> validated line
  let generation = 0;
  let tailInfo = null; // { simState, nextSeq } just after the last planned ball
  const squad = squadNames ?? (names instanceof Map ? [...names.values()] : Object.values(names));

  /**
   * Pre-draw `batchSize` outcomes starting at nextSeq and ask for commentary.
   * Returns { predicted, done }. `done` resolves once; it never rejects and never retries.
   */
  function requestBatch({ simState, nextSeq, batchSize }) {
    const outcomes = [];
    for (let i = 0; i < batchSize; i++) outcomes.push(drawOutcome());
    const { balls: predicted, state: endState } = predictFrom({ simState, nextSeq, outcomes });
    for (const p of predicted) planned.set(p.seq, p.outcome);
    tailInfo = { simState: endState, nextSeq: nextSeq + predicted.length };
    const gen = generation;

    const done = (async () => {
      if (!gemini || predicted.length === 0) return pendingLines;
      try {
        const res = await gemini.generate({
          purpose: 'commentary',
          prompt: buildPrompt(predicted, names),
          timeoutMs,
        });
        if (!res?.ok) return pendingLines; // ERROR, TIMEOUT, BUDGET, NO_KEY
        const parsed = parseBatchResponse(res.text);
        if (!parsed) return pendingLines;
        const valid = validateLines(parsed, { squadNames: squad, seqs: predicted.map((p) => p.seq) });
        if (gen !== generation) return pendingLines; // invalidated while waiting
        for (const [seq, line] of valid) if (planned.has(seq)) pendingLines.set(seq, line);
      } catch {
        // nothing stored, no retry
      }
      return pendingLines;
    })();
    return { predicted, done };
  }

  return {
    requestBatch,
    /** State and seq right after the last planned ball, to continue the plan; null when none. */
    tail() {
      return tailInfo && planned.size > 0 ? tailInfo : null;
    },
    /** Outcome the simulator must play at `seq`, or null when none is planned. */
    take(seq) {
      if (!planned.has(seq)) return null;
      const o = planned.get(seq);
      planned.delete(seq);
      return o;
    },
    /** Line for `seq`, consumed once. */
    takeLine(seq) {
      const l = pendingLines.get(seq);
      pendingLines.delete(seq);
      return l ?? null;
    },
    /** Admin action or reset: drop every planned outcome and pending line. */
    invalidate() {
      generation += 1;
      tailInfo = null;
      planned.clear();
      pendingLines.clear();
    },
    pendingLines,
    planned,
  };
}
