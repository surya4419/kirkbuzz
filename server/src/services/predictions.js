/**
 * Prediction_Service (spec section 9).
 *
 * Window rule (overs are 1-based): while over N-1 is being bowled, over N is
 * open; the first delivery of over N (a wide counts) locks it and opens N+1.
 *   - innings not started / between overs -> the next over to be bowled
 *   - over in progress                    -> the over after it
 *   - past over 20                        -> over 1 of the next innings (or of the next cycle)
 *   - innings ended                       -> over 1 of the next innings (or of the next cycle)
 * The lock is computed from the committed engine state, never from client time,
 * and submit() runs in the same per-match queue as the simulator, so a request
 * cannot slip in after the first delivery of its over.
 *
 * Scoring runs after the sixth legal ball, or when the innings ends mid-over
 * (the runs made so far count). An opened over that is never bowled is void.
 * Scoring is idempotent: every update is filtered on { points: null }.
 *
 * Dependencies (all injectable):
 *   queue        Match_Queue with run(matchId, task)
 *   loadEntry    (matchId) => Promise<{ state, cycle }>; called inside the queue
 *   store        Ball_Store with lastBalls(matchId, n)
 *   predictions  { create(doc), findOne(filter), find(filter), updateMany(filter, set) -> modifiedCount }
 *   broadcastMessage(matchId, message)
 */
import { AppError } from '../lib/errors.js';
import { BUCKETS, overRuns, scoreOver } from './scoring.js';

export const MAX_OVERS = 20;
const SETTLE_WINDOW = 60; // recent balls fetched to rebuild one over (an over is rarely over 12 deliveries)

const nextInnings = (state, cycle) =>
  state.innings === 1 ? { cycle, innings: 2, over: 1 } : { cycle: cycle + 1, innings: 1, over: 1 };

/** The open window { cycle, innings, over } for an engine state and Cycle, or null without a state. */
export function windowOf(state, cycle = 1) {
  if (!state) return null;
  if (state.status === 'ended') return nextInnings(state, cycle);
  const inProgress = (state.overBalls?.length ?? 0) > 0;
  const over = Math.floor(state.legalBalls / 6) + 1 + (inProgress ? 1 : 0);
  if (over > MAX_OVERS) return nextInnings(state, cycle);
  return { cycle, innings: state.innings, over };
}

/** Public prediction shape (spec section 22). */
export const publicPrediction = (p) => ({
  id: String(p.id ?? p._id),
  innings: p.innings,
  over: p.over,
  bucket: p.bucket,
  points: p.points ?? null,
});

export function createPredictionService({
  queue,
  loadEntry,
  store,
  predictions,
  broadcastMessage = () => {},
  onSettled = () => {},
  onError = (err) => console.error('[predictions]', err),
}) {
  /** matchId -> last announced window, to send prediction_window only on change. */
  const announced = new Map();
  const keyOf = (w) => `${w.cycle}:${w.innings}:${w.over}`;

  function send(matchId, w, open) {
    try {
      broadcastMessage(matchId, { type: 'prediction_window', matchId, cycle: w.cycle, innings: w.innings, over: w.over, open });
    } catch (err) {
      onError(err);
    }
  }

  /** On a window change: announce the old one closed and the new one open. */
  function announce(matchId, state, cycle) {
    const w = windowOf(state, cycle);
    if (!w) return;
    const prev = announced.get(matchId);
    if (prev && keyOf(prev) === keyOf(w)) return;
    announced.set(matchId, w);
    if (prev) send(matchId, prev, false);
    send(matchId, w, true);
  }

  /** Current window for GET /matches/:id: { innings, over, open }. Runs inside the queue. */
  function currentWindow(matchId) {
    return queue.run(matchId, async () => {
      const { state, cycle } = await loadEntry(matchId);
      const w = windowOf(state, cycle);
      return w ? { innings: w.innings, over: w.over, open: true } : null;
    });
  }

  /** Submit a prediction. Resolves the public prediction or throws LOCKED / DUPLICATE (409). */
  function submit({ userId, matchId, innings, over, bucket }) {
    if (!BUCKETS.includes(bucket)) throw new AppError('VALIDATION', 400, 'Invalid bucket');
    return queue.run(matchId, async () => {
      const { state, cycle } = await loadEntry(matchId);
      const w = windowOf(state, cycle);
      if (!w || w.innings !== innings || w.over !== over) {
        const hint = w ? ` Predict innings ${w.innings}, over ${w.over}.` : '';
        throw new AppError('LOCKED', 409, `Predictions for this over are closed.${hint}`);
      }
      const uid = String(userId);
      const key = { userId: uid, matchId, cycle: w.cycle, innings, over };
      if (await predictions.findOne(key)) throw new AppError('DUPLICATE', 409, 'You already predicted this over');
      let created;
      try {
        created = await predictions.create({ ...key, bucket, points: null, actualRuns: null });
      } catch (err) {
        // The unique index is the final guard against concurrent duplicates.
        if (err?.code === 11000 || err?.code === 'DUPLICATE') {
          throw new AppError('DUPLICATE', 409, 'You already predicted this over');
        }
        throw err;
      }
      return publicPrediction(created);
    });
  }

  /** The caller's prediction for the open over (or null), and their recent history. */
  function mine({ userId, matchId }) {
    return queue.run(matchId, async () => {
      const { state, cycle } = await loadEntry(matchId);
      const w = windowOf(state, cycle);
      const uid = String(userId);
      const p = w ? await predictions.findOne({ userId: uid, matchId, cycle: w.cycle, innings: w.innings, over: w.over }) : null;
      const history = predictions.recentFor ? await predictions.recentFor(uid, matchId, 20) : [];
      return {
        window: w ? { innings: w.innings, over: w.over, open: true } : null,
        prediction: p ? publicPrediction(p) : null,
        history: history.map((h) => ({ ...publicPrediction(h), actualRuns: h.actualRuns ?? null, void: Boolean(h.void) })),
      };
    });
  }

  /**
   * Score every unscored prediction of one over: one updateMany per bucket,
   * filtered on points: null, so running it twice changes nothing.
   */
  async function settleOver(matchId, cycle, innings, over, balls) {
    const runs = overRuns(balls);
    let changed = 0;
    for (const bucket of BUCKETS) {
      changed += await predictions.updateMany(
        { matchId, cycle, innings, over, bucket, points: null },
        { points: scoreOver(bucket, runs), actualRuns: runs },
      );
    }
    if (changed > 0) onSettled({ matchId, cycle, innings, over });
    return changed;
  }

  /** Overs after `lastOver` in an ended innings were opened but never bowled: void them. */
  function voidUnbowled(matchId, cycle, innings, lastOver) {
    return predictions.updateMany(
      { matchId, cycle, innings, over: { $gt: lastOver }, points: null },
      { points: 0, actualRuns: null, void: true },
    );
  }

  async function overBalls(matchId, cycle, innings, over) {
    return (await store.lastBalls(matchId, SETTLE_WINDOW)).filter(
      (b) => (b.cycle ?? 1) === cycle && b.innings === innings && b.over === over,
    );
  }

  /** Simulator hooks, run inside the queue after a ball is stored. */
  const hooks = {
    async afterBall({ matchId, record, state, cycle }) {
      try {
        announce(matchId, state, cycle);
        const overDone = record.legal && record.ball === 6;
        const inningsDone = state.status === 'ended';
        if (overDone || inningsDone) {
          await settleOver(matchId, cycle, record.innings, record.over, await overBalls(matchId, cycle, record.innings, record.over));
        }
        if (inningsDone) await voidUnbowled(matchId, cycle, record.innings, record.over);
      } catch (err) {
        onError(err);
      }
    },
    async afterReset({ matchId, state, cycle }) {
      try {
        // The abandoned cycle's open overs will never be bowled.
        await predictions.updateMany({ matchId, cycle: cycle - 1, points: null }, { points: 0, actualRuns: null, void: true });
      } catch (err) {
        onError(err);
      }
      announce(matchId, state, cycle);
    },
  };

  return { submit, mine, currentWindow, settleOver, voidUnbowled, hooks, windowOf };
}
