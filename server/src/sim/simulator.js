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
import { newInningsState, playerNameMap } from './roster.js';
import { dismissalType, toBallRecord } from './record.js';
import { shouldRequestAhead } from '../ai/batcher.js';

export const DEMO_MATCH_ID = 'demo';
export const RETRY_MS = 5000;
/** Admin actions (spec section 7). pause auto-resumes after AUTO_RESUME_MS. */
export const ACTIONS = Object.freeze(['start', 'pause', 'step', 'wicket', 'reset']);
export const AUTO_RESUME_MS = 5 * 60 * 1000;
const FOLD_LIMIT = 1000;

const defaultTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h),
};

/** Rebuild the engine Outcome that produced a stored ball record. */
export function outcomeFromBall(b) {
  if (b.extraType === 'wide') return { type: 'wide', runs: Math.max(0, (b.extras ?? 1) - 1) };
  if (b.extraType === 'noball') return { type: 'noball', runs: b.runs ?? 0 };
  if (b.extraType === 'bye' || b.extraType === 'legbye') return { type: b.extraType, runs: b.extras };
  if (b.wicket) return { type: 'wicket', dismissal: dismissalType(b), runs: b.runs ?? 0 };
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
  lookAhead = null,
  presence = null, // { someoneWatching(): boolean }
  commentaryBatch = 0, // balls per Gemini batch; 0 disables batching
  names = playerNameMap(),
  autoResumeMs = AUTO_RESUME_MS,
} = {}) {
  // Batches are requested ahead: when the plan holds <= floor(batch/2) unplayed balls (an empty plan
  // at start counts), so lines usually arrive before their balls are played.
  let batchInFlight = false;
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
  let paused = false;
  let timer = null;
  let resumeTimer = null;
  let busy = false; // a tick or the initial load is running; it schedules the next tick itself
  let target = 0;
  const status = () => (paused || stopped ? 'paused' : 'running');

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
      const complete = first && first.innings === 1 && first.over === 1 && first.delivery === 1;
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
    const res = applyBall(prepared, outcomeFn(entry.nextSeq));
    if (!res.ok) {
      throw new AppError('VALIDATION', 400, `Delivery rejected: ${res.error.reason}`);
    }
    const c = commentaryFor ? commentaryFor(res.ball, entry.nextSeq) : null;
    const record = toBallRecord({
      matchId,
      seq: entry.nextSeq,
      cycle,
      ball: res.ball,
      names,
      commentary: c,
      timestamp: clock.now(),
    });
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
    step: () => sampleOutcome(rng),
    wicket: () => ({ type: 'wicket', dismissal: 'bowled', runs: 0 }),
  };

  function clearResume() {
    if (resumeTimer !== null) timers.clearTimeout(resumeTimer);
    resumeTimer = null;
  }

  /** Stop bowling until resume() or AUTO_RESUME_MS, so the public match never stays stopped. */
  function pause() {
    paused = true;
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    clearResume();
    resumeTimer = timers.setTimeout(() => {
      resumeTimer = null;
      resume();
    }, autoResumeMs);
  }

  function resume() {
    clearResume();
    if (!paused) return;
    paused = false;
    if (stopped || timer !== null || busy) return;
    target = clock.now();
    scheduleNext();
  }

  /**
   * Admin simulation: start | pause | step | wicket | reset. Resolves { status, seq }.
   * Rejects with NOT_FOUND (unknown match) or VALIDATION (unsupported action) before any change.
   */
  async function simulate(matchId, action) {
    // isKnownMatch may be async (database lookup), so await it.
    if (!(await isKnownMatch(matchId))) throw new AppError('NOT_FOUND', 404, 'Match not found');
    if (!ACTIONS.includes(action)) {
      throw new AppError('VALIDATION', 400, `Unsupported action. Use one of: ${ACTIONS.join(', ')}`);
    }
    if (action === 'pause') {
      pause();
      return { status: status(), seq: (entries.get(matchId)?.nextSeq ?? 1) - 1 };
    }
    if (action === 'start') {
      resume();
      return { status: status(), seq: (entries.get(matchId)?.nextSeq ?? 1) - 1 };
    }
    return queue.run(matchId, async () => {
      lookAhead?.invalidate?.(matchId); // planned outcomes no longer match
      if (action === 'reset') {
        const r = await reset(matchId);
        return { status: status(), seq: r.seq };
      }
      const record = await deliver(matchId, actionOutcome[action]);
      return { status: status(), seq: record.seq };
    });
  }

  function scheduleNext() {
    if (stopped || paused) return;
    target += interval;
    let delay = target - clock.now();
    if (delay < 0) {
      delay = 0;
      target = clock.now();
    }
    timer = timers.setTimeout(tick, delay);
  }

  /**
   * Fire-and-forget batch request for the NEXT balls (Req 12.3, 12.4, 12.7).
   * Never awaited by the tick; at most one batch in flight; no outcomes are
   * pre-drawn unless someone is watching.
   */
  function maybeRequestBatch() {
    try {
      if (!lookAhead?.requestBatch || !(commentaryBatch >= 1)) return;
      if (batchInFlight) return;
      const watching = presence?.someoneWatching?.() === true;
      const remaining = lookAhead.planned?.size ?? 0;
      if (!shouldRequestAhead({ remaining, batchSize: commentaryBatch, watching })) return;
      const entry = entries.get(DEMO_MATCH_ID);
      if (!entry) return;
      // Continue the plan where it ends (also across an innings or cycle boundary); else start from the committed state.
      const tail = lookAhead.tail?.();
      const from =
        tail && tail.nextSeq === entry.nextSeq + remaining
          ? tail
          : { simState: advance(entry.state, entry.cycle).state, nextSeq: entry.nextSeq };
      batchInFlight = true;
      const { done } = lookAhead.requestBatch({ ...from, batchSize: commentaryBatch });
      Promise.resolve(done)
        .catch((err) => onError(err))
        .finally(() => {
          batchInFlight = false;
        });
    } catch (err) {
      batchInFlight = false;
      onError(err);
    }
  }

  async function tick() {
    timer = null;
    if (stopped || paused) return;
    busy = true;
    try {
      await queue.run(DEMO_MATCH_ID, async () => {
        await deliver(DEMO_MATCH_ID, (seq) => lookAhead?.take?.(seq) ?? sampleOutcome(rng));
        maybeRequestBatch();
      });
    } catch (err) {
      onError(err);
    }
    busy = false;
    scheduleNext();
  }

  async function init() {
    if (stopped) return;
    busy = true;
    try {
      await queue.run(DEMO_MATCH_ID, () => ensureLoaded(DEMO_MATCH_ID));
    } catch (err) {
      onError(err);
      busy = false;
      if (!stopped) timer = timers.setTimeout(init, RETRY_MS);
      return;
    }
    busy = false;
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
      entries.clear(); // reload from the store: another instance may have advanced it (takeover continues at maxSeq + 1)
      return init();
    },
    stop() {
      stopped = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      clearResume();
    },
    /** 'running' or 'paused' (stopped counts as paused). */
    status,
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
