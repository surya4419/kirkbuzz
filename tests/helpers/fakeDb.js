// In-memory stand-in for the MongoDB driver's `db` object, covering only the calls
// the seed and index code make. Equality filters only; $set / $setOnInsert / $unset.
import { COLLECTION_NAMES } from '../../server/src/models/index.js';

const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => doc[k] === v);

function applyUpdate(doc, update, inserting) {
  Object.assign(doc, update.$set ?? {});
  if (inserting) Object.assign(doc, update.$setOnInsert ?? {});
  for (const k of Object.keys(update.$unset ?? {})) delete doc[k];
}

export function fakeDb(initial = {}) {
  const data = Object.fromEntries(COLLECTION_NAMES.map((n) => [n, structuredClone(initial[n] ?? [])]));
  const indexes = new Map();
  const updateOne = (name, filter, update, opts = {}) => {
    const doc = data[name].find((d) => matches(d, filter));
    if (doc) {
      applyUpdate(doc, update, false);
      return { matchedCount: 1, upsertedCount: 0 };
    }
    if (!opts.upsert) return { matchedCount: 0, upsertedCount: 0 };
    const fresh = { ...filter };
    applyUpdate(fresh, update, true);
    data[name].push(fresh);
    return { matchedCount: 0, upsertedCount: 1 };
  };
  return {
    data,
    indexes,
    collection: (name) => ({
      countDocuments: async (filter = {}) => data[name].filter((d) => matches(d, filter)).length,
      insertMany: async (docs) => void data[name].push(...structuredClone(docs)),
      insertOne: async (doc) => void data[name].push(structuredClone(doc)),
      findOne: async (filter) => structuredClone(data[name].find((d) => matches(d, filter)) ?? null),
      updateOne: async (filter, update, opts) => updateOne(name, filter, update, opts),
      bulkWrite: async (ops) => {
        let upsertedCount = 0;
        for (const op of ops) {
          const { filter, update, upsert } = op.updateOne;
          upsertedCount += updateOne(name, filter, update, { upsert }).upsertedCount;
        }
        return { upsertedCount };
      },
      createIndex: async (keys, opts) => void indexes.set(`${name}:${JSON.stringify(keys)}`, opts),
    }),
  };
}
