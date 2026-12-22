import { describe, it, expect } from 'vitest';
import bcrypt from 'bcryptjs';
import { INDEX_SPECS, ensureIndexes } from '../server/src/models/indexes.js';
import { seedIfEmpty } from '../server/src/models/seed.js';
import { mapDuplicateError } from '../server/src/models/duplicate.js';
import { COLLECTION_NAMES } from '../server/src/models/index.js';
import { MAX_POOL_SIZE } from '../server/src/models/connect.js';
import { createSeededRng } from '../server/src/lib/rng.js';
import { createFakeClock } from '../server/src/lib/clock.js';

// In-memory stand-in for the driver's db object (no MongoDB needed).
function fakeDb(initial = {}) {
  const data = Object.fromEntries(COLLECTION_NAMES.map((n) => [n, [...(initial[n] ?? [])]]));
  const indexes = [];
  return {
    data,
    indexes,
    collection: (name) => ({
      countDocuments: async () => data[name].length,
      insertMany: async (docs) => void data[name].push(...docs),
      insertOne: async (doc) => void data[name].push(doc),
      createIndex: async (keys, opts) => void indexes.push([name, keys, opts]),
    }),
  };
}

describe('models', () => {
  it('declares every design index with the required TTLs and unique flags', () => {
    const find = (c, k) => INDEX_SPECS.find(([cc, kk]) => cc === c && JSON.stringify(kk) === JSON.stringify(k));
    expect(find('balls', { createdAt: 1 })[2].expireAfterSeconds).toBe(604800);
    expect(find('chats', { createdAt: 1 })[2].expireAfterSeconds).toBe(86400);
    expect(find('balls', { matchId: 1, seq: 1 })[2].unique).toBe(true);
    expect(find('users', { email: 1 })[2].unique).toBe(true);
    expect(find('predictions', { userId: 1, matchId: 1, cycle: 1, innings: 1, over: 1 })[2].unique).toBe(true);
    expect(INDEX_SPECS).toHaveLength(10);
    expect(MAX_POOL_SIZE).toBe(10);
  });

  it('ensureIndexes rejects with the cause when creation fails', async () => {
    const db = { collection: () => ({ createIndex: async () => { throw new Error('boom'); } }) };
    await expect(ensureIndexes(db)).rejects.toThrow(/Index creation failed.*boom/);
  });

  it('seeds demo match, 22 players and a hashed admin into empty collections', async () => {
    const db = fakeDb();
    const env = { ADMIN_EMAIL: 'Admin@Example.com', ADMIN_PASSWORD: 'pw-for-test' };
    expect(await seedIfEmpty({ db, env, clock: createFakeClock(1000) })).toEqual({ seeded: true });
    expect(db.data.matches).toHaveLength(1);
    expect(db.data.matches[0]._id).toBe('demo');
    expect(db.data.matches[0].teams.map((t) => t.players.length)).toEqual([11, 11]);
    expect(db.data.players).toHaveLength(22);
    const admin = db.data.users[0];
    expect(admin.role).toBe('admin');
    expect(admin.email).toBe('admin@example.com');
    expect(admin.passwordHash).not.toBe(env.ADMIN_PASSWORD);
    expect(await bcrypt.compare(env.ADMIN_PASSWORD, admin.passwordHash)).toBe(true);
    // restart does not duplicate
    expect(await seedIfEmpty({ db, env })).toEqual({ seeded: false });
    expect(db.data.players).toHaveLength(22);
  });

  it('does not seed when any collection already has data', async () => {
    const db = fakeDb({ aiUsage: [{ _id: '2024-01-01', count: 1 }] });
    expect(await seedIfEmpty({ db, env: {} })).toEqual({ seeded: false });
    expect(db.data.users).toHaveLength(0);
  });

  it('aborts seeding when admin credentials are empty', async () => {
    const db = fakeDb();
    await expect(seedIfEmpty({ db, env: { ADMIN_EMAIL: '', ADMIN_PASSWORD: 'x' } })).rejects.toThrow(/ADMIN_EMAIL/);
    await expect(seedIfEmpty({ db, env: { ADMIN_EMAIL: 'a@b.c' } })).rejects.toThrow(/ADMIN_PASSWORD/);
    expect(db.data.users).toHaveLength(0);
  });

  it('maps E11000 to DUPLICATE and passes other errors through', () => {
    const mapped = mapDuplicateError({ code: 11000 });
    expect(mapped.code).toBe('DUPLICATE');
    expect(mapped.status).toBe(409);
    const other = new Error('x');
    expect(mapDuplicateError(other)).toBe(other);
  });

  it('seeded rng is reproducible and fake clock advances', () => {
    const a = createSeededRng(7);
    const b = createSeededRng(7);
    expect([a(), a()]).toEqual([b(), b()]);
    const c = createFakeClock(5);
    expect(c.advance(10)).toBe(15);
  });
});
