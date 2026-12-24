// In-memory predictions collection with the same contract as the Mongoose adapter in
// server/src/index.js, including the unique (userId, matchId, cycle, innings, over) index.
const UNIQUE = ['userId', 'matchId', 'cycle', 'innings', 'over'];

function test(value, cond) {
  if (cond && typeof cond === 'object' && '$gt' in cond) return value > cond.$gt;
  return value === cond;
}
const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => test(doc[k] ?? null, v));

export function fakePredictions() {
  const rows = [];
  let n = 0;
  let t = 0;
  return {
    rows,
    async create(doc) {
      if (rows.some((r) => UNIQUE.every((k) => r[k] === doc[k]))) {
        const err = new Error('E11000 duplicate key');
        err.code = 11000;
        throw err;
      }
      const row = { _id: `p${++n}`, points: null, actualRuns: null, void: false, createdAt: new Date(++t), ...doc };
      rows.push(row);
      return { ...row };
    },
    async findOne(filter) {
      const r = rows.find((x) => matches(x, filter));
      return r ? { ...r } : null;
    },
    async find(filter) {
      return rows.filter((x) => matches(x, filter)).map((r) => ({ ...r }));
    },
    async updateMany(filter, set) {
      let changed = 0;
      for (const r of rows) {
        if (!matches(r, filter)) continue;
        Object.assign(r, set);
        changed += 1;
      }
      return changed;
    },
    async recentFor(userId, matchId, limit) {
      return rows
        .filter((r) => r.userId === userId && r.matchId === matchId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
  };
}
