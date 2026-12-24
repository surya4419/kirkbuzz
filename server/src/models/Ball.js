import { Ball } from './index.js';
import { withDuplicateMapping } from './duplicate.js';

export const DEFAULT_BALLS_LIMIT = 500;

/**
 * Ball_Store. The model is injectable so tests can pass an in-memory fake that
 * implements create(doc), find(filter).sort().limit().lean() and findOne(filter).sort().lean().
 */
export function createBallStore(model = Ball) {
  return {
    /** Throws DUPLICATE (409) on a unique-index violation on (matchId, seq). */
    async insertBall(ball) {
      await withDuplicateMapping(() => model.create(ball));
    },

    /** Balls with seq > since, ascending by seq. */
    async ballsSince(matchId, since, limit = DEFAULT_BALLS_LIMIT) {
      const rows = await model
        .find({ matchId, seq: { $gt: since } })
        .sort({ seq: 1 })
        .limit(limit)
        .lean();
      return rows;
    },

    /** Highest stored seq for the match, or 0 when there are none. */
    async maxSeq(matchId) {
      const row = await model.findOne({ matchId }).sort({ seq: -1 }).lean();
      return row ? row.seq : 0;
    },

    /** Attach the detailed AI line to a stored ball. */
    async setDetail(matchId, seq, text) {
      await model.updateOne({ matchId, seq }, { $set: { aiCommentary: text } });
    },
    /** Lowest stored seq of one cycle, or null when that cycle has no balls yet. */
    async firstSeqOfCycle(matchId, cycle) {
      const row = await model.findOne({ matchId, cycle }).sort({ seq: 1 }).lean();
      return row ? row.seq : null;
    },
    /** The last `n` balls of the match, ascending by seq. */
    async lastBalls(matchId, n = DEFAULT_BALLS_LIMIT) {
      const rows = await model.find({ matchId }).sort({ seq: -1 }).limit(n).lean();
      return rows.reverse();
    },
  };
}

export const store = createBallStore();
export { Ball };
