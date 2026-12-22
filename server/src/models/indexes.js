import mongoose from 'mongoose';

export const BALL_TTL_SECONDS = 604800; // 7 days
export const CHAT_TTL_SECONDS = 86400; // 24 hours

/** Every index from the design, as [collection, keys, options]. */
export const INDEX_SPECS = [
  ['balls', { createdAt: 1 }, { expireAfterSeconds: BALL_TTL_SECONDS }],
  ['balls', { matchId: 1, seq: 1 }, { unique: true }],
  ['chats', { createdAt: 1 }, { expireAfterSeconds: CHAT_TTL_SECONDS }],
  ['chats', { matchId: 1, createdAt: -1 }, {}],
  ['users', { email: 1 }, { unique: true }],
  ['predictions', { userId: 1, matchId: 1, innings: 1, over: 1 }, { unique: true }],
  ['predictions', { matchId: 1, innings: 1, over: 1, scored: 1 }, {}],
  ['users', { points: -1, createdAt: 1, _id: 1 }, {}],
  ['pushSubs', { endpoint: 1 }, { unique: true }],
  ['commentary', { key: 1 }, { unique: true }],
];

/**
 * Create all indexes. createIndex is idempotent, so a second call leaves
 * existing indexes and data unchanged. Any failure rejects with an error that
 * names the cause so the caller can abort startup.
 */
export async function ensureIndexes(db = mongoose.connection.db) {
  if (!db) throw new Error('Index creation failed: no database connection');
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
