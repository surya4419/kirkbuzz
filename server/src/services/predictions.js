/**
 * Prediction_Service (Req 9). Submission, lock and settlement all run inside the
 * Match_Queue, so the lock is atomic with the first delivery of an over.
 *
 * The open over is derived from the committed engine state, so it is correct for
 * both innings, every cycle and after a restart:
 *   - innings ended           -> next innings (or next cycle), over 0
 *   - over in progress        -> floor(legalBalls / 6) + 1 (current over is locked)
 *   - no delivery in the over -> floor(legalBalls / 6)
 *
 * Dependencies (all injectable):
 *   queue        Match_Queue with run(matchId, task)
 *   loadEntry    (matchId) => Promise<{ state, cycle }>; called inside the queue
 *   store        Ball_Store with lastBalls(matchId, n)
 *   predictions  { create(doc), find(filter), findOne(filter), markScored(id, points) -> modifiedCount }
 *   users        { addPoints(userId, points) }
 *   broadcastMessage(matchId, message)
 */
import { AppError } from '../lib/errors.js';
import { BUCKETS, overRuns, scoreOver } from './scoring.js';

export const MAX_OVERS = 20;
const SETTLE_WINDOW = 60; // recent balls fetched to rebuild one over (max ~30 deliveries)

/** The window open for predictions given an engine state and Cycle: { cycle, innings, over } or null. */
export function windowOf(state, cycle = 1) {
  if (!state) return null;
  if (state.status === 'ended') {
    return state.innings === 1
      ? { cycle, innings: 2, over: 0 }
      : { cycle: cycle + 1, innings: 1, over: 0 };
  }
  const over = Math.floor(state.legalBalls / 6) + (state.overBalls?.length > 0 ? 1 : 0);
  if (over >= MAX_OVERS) return null;
  return { cycle, innings: state.innings, over };
}

export function createPredictionService({
  queue,
  loadEntry,
  store,
  predictions,
  users,
  broadcastMessage = () => {},
  onSettled = () => {},
  onError = (err) => console.error('[predictions]', err),
}) {
  /** matchId -> last broadcast window key, to avoid repeating prediction_window. */
  const announced = new Map();
  const keyOf = (w) => (w ? `${w.cycle}:${w.innings}:${w.over}` : 'none');

  function announce(matchId, state, cycle) {
    const w = windowOf(state, cycle);
    if (!w) return;
    const key = keyOf(w);
    if (announced.get(matchId) === key) return;
    announced.set(matchId, key);
    try {
      broadcastMessage(matchId, { type: 'prediction_window', matchId, cycle: w.cycle, innings: w.innings, over: w.over });
    } catch (err) {
      onError(err);
    }
  }

  /** Submit a prediction. Runs inside the queue. Resolves { over, bucket } or throws LOCKED/DUPLICATE. */
  function submit({ userId, matchId, innings, over, bucket }) {
    if (!BUCKETS.includes(bucket)) throw new AppError('VALIDATION', 400, 'Invalid bucket');
    return queue.run(matchId, async () => {
      const { state, cycle } = await loadEntry(matchId);
      const w = windowOf(state, cycle);
      if (!w || w.innings !== innings || w.over !== over) {
        throw new AppError('LOCKED', 409, 'Predictions for this over are closed');
      }
      const uid = String(userId);
      const existing = await predictions.findOne({ userId: uid, matchId, cycle: w.cycle, innings, over });
      if (existing) throw new AppError('DUPLICATE', 409, 'You already predicted this over');
      try {
        await predictions.create({ userId: uid, matchId, cycle: w.cycle, innings, over, bucket });
      } catch (err) {
        if (err?.code === 11000 || err?.code === 'E11000' || err?.code === 'DUPLICATE') {
          throw new AppError('DUPLICATE', 409, 'You already predicted this over');
        }
        throw err;
      }
      return { over, bucket };
    });
  }

  /** The caller's prediction for the currently open over (or null). */
  function mine({ userId, matchId }) {
    return queue.run(matchId, async () => {
      const { state, cycle } = await loadEntry(matchId);
      const w = windowOf(state, cycle);
      if (!w) return { window: null, prediction: null };
      const p = await predictions.findOne({ userId: String(userId), matchId, cycle: w.cycle, innings: w.innings, over: w.over });
      return { window: w, prediction: p ? { over: p.over, bucket: p.bucket } : null };
    });
  }

  /** Idempotent: each prediction is scored once via updateOne({ _id, scored: false }). */
  async function settleOver(matchId, innings, over, cycle) {
    const rows = await predictions.find({ matchId, ...(cycle == null ? {} : { cycle }), innings, over, scored: false });
    if (rows.length === 0) return 0;
    const balls = (await store.lastBalls(matchId, SETTLE_WINDOW)).filter(
      (b) => b.innings === innings && b.over === over && (cycle == null || (b.cycle ?? 1) === cycle),
    );
    const runs = overRuns(balls);
    let changed = 0;
    for (const p of rows) {
      const points = scoreOver(p.bucket, runs);
      const modified = await predictions.markScored(p._id, points);
      if (modified === 1) {
        if (points > 0) await users.addPoints(p.userId, points);
        changed += 1;
      }
    }
    if (changed > 0) onSettled({ matchId, cycle, innings, over });
    return changed;
  }

  /** Simulator hooks, run inside the queue after a ball is stored. */
  const hooks = {
    async afterBall({ matchId, record, state, cycle }) {
      try {
        // The first delivery of an over locks it; the window moves to over + 1.
        announce(matchId, state, cycle);
        // Sixth legal ball of an over: the over is complete, settle it.
        if (record.legal && record.ball === 6) {
          await settleOver(matchId, record.innings, record.over, cycle);
        }
      } catch (err) {
        onError(err);
      }
    },
    async afterReset({ matchId, state, cycle }) {
      announce(matchId, state, cycle);
    },
  };

  return { submit, mine, settleOver, hooks, windowOf };
}
