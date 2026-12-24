import mongoose from 'mongoose';

export const BALL_TTL_SECONDS = 604800; // 7 days
export const CHAT_TTL_SECONDS = 86400; // 24 hours

/** One prediction per user per over per Cycle (the demo match wraps into new Cycles). */
export const PREDICTION_UNIQUE_KEY = { userId: 1, matchId: 1, cycle: 1, innings: 1, over: 1 };

/** Every index from the design, as [collection, keys, options]. */
export const INDEX_SPECS = [
  ['balls', { createdAt: 1 }, { expireAfterSeconds: BALL_TTL_SECONDS }],
  ['balls', { matchId: 1, seq: 1 }, { unique: true }],
  ['chats', { createdAt: 1 }, { expireAfterSeconds: CHAT_TTL_SECONDS }],
  ['chats', { matchId: 1, createdAt: -1 }, {}],
  ['users', { email: 1 }, { unique: true }],
  ['predictions', PREDICTION_UNIQUE_KEY, { unique: true }],
  ['predictions', { matchId: 1, cycle: 1, innings: 1, over: 1, points: 1 }, {}],
  ['predictions', { matchId: 1, userId: 1 }, {}],
  ['pushSubs', { endpoint: 1 }, { unique: true }],
  ['commentary', { key: 1 }, { unique: true }],
];

/**
 * Drop a stale unique index on predictions (for example the pre-cycle
 * (userId, matchId, innings, over) one) so it cannot keep blocking new Cycles.
 * Only unique indexes whose key pattern differs from the current one are dropped.
 */
export async function dropStalePredictionIndexes(db, log = console) {
  const coll = db.collection('predictions');
  if (typeof coll.indexes !== 'function') return [];
  let existing;
  try {
    existing = await coll.indexes();
  } catch (err) {
    if (err?.code === 26 || /ns does not exist|not found/i.test(err?.message ?? '')) return [];
    throw err;
  }
  const wanted = JSON.stringify(PREDICTION_UNIQUE_KEY);
  const dropped = [];
  for (const idx of existing) {
    if (!idx.unique || idx.name === '_id_') continue;
    if (JSON.stringify(idx.key) === wanted) continue;
    await coll.dropIndex(idx.name);
    dropped.push(idx.name);
    log.info?.(`[indexes] dropped stale unique index on predictions: ${JSON.stringify(idx.key)}`);
  }
  return dropped;
}

/**
 * Create all indexes. createIndex is idempotent, so a second call leaves
 * existing indexes and data unchanged. Any failure rejects with an error that
 * names the cause so the caller can abort startup.
 */
export async function ensureIndexes(db = mongoose.connection.db, log = console) {
  if (!db) throw new Error('Index creation failed: no database connection');
  try {
    await dropStalePredictionIndexes(db, log);
  } catch (err) {
    const wrapped = new Error(`Index creation failed on predictions (drop stale index): ${err.message}`);
    wrapped.cause = err;
    throw wrapped;
  }
  for (const [collection, keys, options] of INDEX_SPECS) {
    try {
      await db.collection(collection).createIndex(keys, options);
    } catch (err) {
      const wrapped = new Error(
        `Index creation failed on ${collection} ${JSON.stringify(keys)}: ${err.message}`,
      );
      wrapped.cause = err;
      throw wrapped;
    }
  }
}
