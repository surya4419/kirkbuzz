/**
 * Demo match Simulator (Req 3, 7.4, 7.5).
 *
 * Broadcast contract: broadcast(matchId, ballRecord) is called once per
 * delivery, only after store.insertBall(ballRecord) has succeeded and the
 * record was pushed to the match's ring buffer. ballRecord is the stored
 * document: { matchId, seq, cycle, ...engine ball, commentary,
 * commentarySource, timestamp }.
 *
 * Every dependency is injectable: store, rings (matchId -> ring buffer),
 * broadcast, clock, rng, ballIntervalMs, timers, queue.
 */
import { AppError } from '../lib/errors.js';
import { systemClock } from '../lib/clock.js';
import { systemRng } from '../lib/rng.js';
import { applyBall } from '../engine/applyBall.js';
import { createRingBuffer } from '../ws/ringBuffer.js';
import { parseBallInterval } from '../config.js';
import { createMatchQueue } from './matchQueue.js';
import { sampleOutcome } from './sampler.js';
import { newInningsState } from './roster.js';

export const DEMO_MATCH_ID = 'demo';
export const RETRY_MS = 5000;
export const ACTIONS = Object.freeze(['ball', 'wicket', 'boundary', 'reset']);
const FOLD_LIMIT = 1000;

const defaultTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h),
};

/** Rebuild the engine Outcome that produced a stored ball. */
export function outcomeFromBall(b) {
  if (!b.legal) return { type: b.extraType, runs: Math.max(0, (b.extras ?? 1) - 1) };
  if (b.extraType === 'bye') return { type: 'bye', runs: b.extras };
  if (b.wicket) return { type: 'wicket', dismissal: b.dismissal, runs: b.runs ?? 0 };
  return { type: 'runs', runs: b.runs ?? 0 };
}

/**
 * Fold stored balls of one cycle (ascending) through the engine.
 * Returns the resulting innings state, or null when the balls do not replay.
 */
export function foldCycle(balls) {
  let state = newInningsState(1);
  for (const b of balls) {
    if (state.status === 'ended' && state.innings === 1) state = newInningsState(2, state.runs);
    if (b.innings !== state.innings) return null;
    const r = applyBall(state, outcomeFromBall(b));
    if (!r.ok) return null;
    if (b.score && r.ball.score.runs !== b.score.runs) return null;
    state = r.state;
  }
  return state;
}

/** Move an ended innings on: innings 1 -> 2, innings 2 -> new Cycle. */
function advance(state, cycle) {
  if (state.status !== 'ended') return { state, cycle };
  if (state.innings === 1) return { state: newInningsState(2, state.runs), cycle };
  return { state: newInningsState(1), cycle: cycle + 1 };
}

export function createSimulator({
  store,
  broadcast = () => {},
  rings,
  queue = createMatchQueue(),
  clock = systemClock,
  rng = systemRng,
  ballIntervalMs,
  timers = defaultTimers,
  isKnownMatch = (id) => id === DEMO_MATCH_ID,
  commentaryFor,
  onError = (err) => console.error('[simulator]', err),
  hooks = {},
} = {}) {
  const interval = parseBallInterval(ballIntervalMs).value;
  const ringMap = new Map();
  const ringFor = (id) => {
    if (typeof rings === 'function') return rings(id);
    if (rings instanceof Map) {
      if (!rings.has(id)) rings.set(id, createRingBuffer());
      return rings.get(id);
    }
    if (rings && typeof rings.push === 'function') return rings; // single ring
    if (!ringMap.has(id)) ringMap.set(id, createRingBuffer());
    return ringMap.get(id);
  };

  /** matchId -> { state, nextSeq, cycle } committed state */
  const entries = new Map();
  let stopped = true;
  let timer = null;
  let target = 0;

  /** Load committed state from the store. Runs inside the queue. */
  async function ensureLoaded(matchId) {
    if (entries.has(matchId)) return entries.get(matchId);
    const maxSeq = await store.maxSeq(matchId);
    let entry;
    if (maxSeq === 0) {
      entry = { state: newInningsState(1), nextSeq: 1, cycle: 1 };
    } else {
      const stored = await store.lastBalls(matchId, FOLD_LIMIT);
      const last = stored[stored.length - 1];
      const cycle = last?.cycle ?? 1;
      const current = stored.filter((b) => (b.cycle ?? 1) === cycle);
      const first = current[0];
      const complete = first && first.innings === 1 && first.over === 0 && first.delivery === 1;
      const folded = complete ? foldCycle(current) : null;
      entry = folded
        ? { state: folded, nextSeq: maxSeq + 1, cycle }
        : { state: newInningsState(1), nextSeq: maxSeq + 1, cycle: cycle + 1 };
    }
    entries.set(matchId, entry);
    return entry;
  }

  /**
   * One delivery: applyBall, persist, ring push, broadcast.
   * State and Seq are committed only after the insert succeeds.
   */
  async function deliver(matchId, outcomeFn) {
    const entry = await ensureLoaded(matchId);
    const { state: prepared, cycle } = advance(entry.state, entry.cycle);
    await runHook('beforeBall', { matchId, state: prepared, cycle });
    const res = applyBall(prepared, outcomeFn());
    if (!res.ok) {
      throw new AppError('VALIDATION', 400, `Delivery rejected: ${res.error.reason}`);
    }
    const c = commentaryFor ? commentaryFor(res.ball, entry.nextSeq) : null;
    const record = {
      matchId,
      seq: entry.nextSeq,
      cycle,
      ...res.ball,
      commentary: c?.text ?? '',
      commentarySource: c?.source ?? 'template',
      timestamp: clock.now(),
    };
    await store.insertBall(record); // throws -> nothing committed, nothing broadcast
    entry.state = res.state;
    entry.cycle = cycle;
    entry.nextSeq = record.seq + 1;
    try {
      ringFor(matchId).push(record);
    } catch (err) {
      onError(err);
    }
    try {
      broadcast(matchId, record);
    } catch (err) {
      onError(err);
    }
    await runHook('afterBall', { matchId, record, state: res.state, cycle });
    return record;
  }

  /** Optional hooks run inside the Match_Queue; a failing hook never fails the delivery. */
  async function runHook(name, ctx) {
    if (typeof hooks[name] !== 'function') return;
    try {
      await hooks[name](ctx);
    } catch (err) {
      onError(err);
    }
  }

  function reset(matchId) {
    return ensureLoaded(matchId).then(async (entry) => {
      entry.state = newInningsState(1);
      entry.cycle += 1;
      await runHook('afterReset', { matchId, state: entry.state, cycle: entry.cycle });
      return { ok: true, seq: entry.nextSeq - 1 };
    });
  }

  const actionOutcome = {
    ball: () => sampleOutcome(rng),
    wicket: () => ({ type: 'wicket', dismissal: 'bowled', runs: 0 }),
    boundary: () => ({ type: 'runs', runs: rng() < 11 / 16 ? 4 : 6 }),
  };

  /**
   * Admin simulation. Rejects with NOT_FOUND (unknown match) or VALIDATION
   * (unsupported action) before touching any state.
   */
  async function simulate(matchId, action) {
    // isKnownMatch may be async (database lookup), so await it.
    if (!(await isKnownMatch(matchId))) throw new AppError('NOT_FOUND', 404, 'Match not found');
    if (!ACTIONS.includes(action)) {
      throw new AppError('VALIDATION', 400, `Unsupported action. Use one of: ${ACTIONS.join(', ')}`);
    }
    return queue.run(matchId, async () => {
      if (action === 'reset') return reset(matchId);
      const record = await deliver(matchId, actionOutcome[action]);
      return { ok: true, seq: record.seq };
    });
  }

  function scheduleNext() {
    if (stopped) return;
    target += interval;
    let delay = target - clock.now();
    if (delay < 0) {
      delay = 0;
      target = clock.now();
    }
    timer = timers.setTimeout(tick, delay);
  }

  async function tick() {
    timer = null;
    if (stopped) return;
    try {
      await queue.run(DEMO_MATCH_ID, () => deliver(DEMO_MATCH_ID, () => sampleOutcome(rng)));
    } catch (err) {
      onError(err);
    }
    scheduleNext();
  }

  async function init() {
    if (stopped) return;
    try {
      await queue.run(DEMO_MATCH_ID, () => ensureLoaded(DEMO_MATCH_ID));
    } catch (err) {
      onError(err);
      if (!stopped) timer = timers.setTimeout(init, RETRY_MS);
      return;
    }
    if (stopped) return;
    timer = null;
    target = clock.now();
    scheduleNext();
  }

  return {
    /** Begin the demo match. Resolves after the first load attempt. */
    start() {
      if (!stopped) return Promise.resolve();
      stopped = false;
      return init();
    },
    stop() {
      stopped = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
    },
    simulate,
    /**
     * Committed { state, cycle, nextSeq } for a match, loading it from the store if needed.
     * MUST be called from inside the Match_Queue.
     */
    loadEntry: (matchId) => ensureLoaded(matchId),
    /** Committed view for tests and diagnostics. */
    peek: (matchId) => entries.get(matchId) ?? null,
  };
}
