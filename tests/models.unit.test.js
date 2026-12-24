import { describe, it, expect } from 'vitest';
import bcrypt from 'bcryptjs';
import { INDEX_SPECS, ensureIndexes } from '../server/src/models/indexes.js';
import { seedIfEmpty } from '../server/src/models/seed.js';
import { mapDuplicateError } from '../server/src/models/duplicate.js';
import { fakeDb } from './helpers/fakeDb.js';
import { MAX_POOL_SIZE } from '../server/src/models/connect.js';
import { createSeededRng } from '../server/src/lib/rng.js';
import { createFakeClock } from '../server/src/lib/clock.js';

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

  it('seeds the demo match, the 22 section 23 players and a hashed admin into an empty database', async () => {
    const db = fakeDb();
    const env = { ADMIN_EMAIL: 'Admin@Example.com', ADMIN_PASSWORD: 'pw-for-test' };
    expect(await seedIfEmpty({ db, env, clock: createFakeClock(1000) })).toEqual({ seeded: true });
    expect(db.data.matches).toHaveLength(1);
    expect(db.data.matches[0]).toMatchObject({ _id: 'demo', teamA: 'Hyderabad Falcons', teamB: 'Coastal Chargers', status: 'live' });
    expect(db.data.players).toHaveLength(22);
    const byId = Object.fromEntries(db.data.players.map((p) => [p._id, p]));
    expect(byId.f1).toMatchObject({ name: 'R. Varma', team: 'Hyderabad Falcons', kind: 'batter' });
    expect(byId.f5).toMatchObject({ name: 'V. Chauhan', kind: 'wicketkeeper' });
    expect(byId.c7).toMatchObject({ name: 'K. Das', team: 'Coastal Chargers', kind: 'bowler' });
    const admin = db.data.users[0];
    expect(admin.role).toBe('admin');
    expect(admin.email).toBe('admin@example.com');
    expect(admin.passwordHash).not.toBe(env.ADMIN_PASSWORD);
    expect(await bcrypt.compare(env.ADMIN_PASSWORD, admin.passwordHash)).toBe(true);
    // A restart changes nothing.
    const before = JSON.stringify(db.data);
    expect(await seedIfEmpty({ db, env })).toEqual({ seeded: false });
    expect(JSON.stringify(db.data)).toBe(before);
  });
  it('fills in whatever is missing when other collections already hold data', async () => {
    const db = fakeDb({ aiUsage: [{ _id: '2024-01-01', count: 1 }], chats: [{ matchId: 'demo' }] });
    const env = { ADMIN_EMAIL: 'a@b.co', ADMIN_PASSWORD: 'pw-for-test' };
    expect(await seedIfEmpty({ db, env })).toEqual({ seeded: true });
    expect(db.data.matches).toHaveLength(1);
    expect(db.data.players).toHaveLength(22);
    expect(db.data.users).toHaveLength(1);
    expect(db.data.chats).toHaveLength(1);
  });
  it('corrects renamed players and never overwrites the live match fields', async () => {
    const db = fakeDb({
      matches: [{ _id: 'demo', title: 'old', teams: [], currentCycle: 7, lastSeq: 900, status: 'live' }],
      players: [{ _id: 'f1', matchId: 'demo', teamId: 'f', name: 'Arjun Rao', role: 'batter', order: 1 }],
    });
    await seedIfEmpty({ db, env: { ADMIN_EMAIL: 'a@b.co', ADMIN_PASSWORD: 'pw-for-test' } });
    expect(db.data.matches[0]).toMatchObject({ currentCycle: 7, lastSeq: 900, teamA: 'Hyderabad Falcons' });
    expect(db.data.matches[0].title).toBeUndefined();
    const f1 = db.data.players.find((p) => p._id === 'f1');
    expect(f1).toMatchObject({ name: 'R. Varma', kind: 'batter' });
    expect(f1.role).toBeUndefined();
  });
  it('never promotes an existing account that uses the admin email', async () => {
    const db = fakeDb({ users: [{ email: 'a@b.co', passwordHash: 'x', name: 'Mallory', role: 'fan' }] });
    await seedIfEmpty({ db, env: { ADMIN_EMAIL: 'A@B.co', ADMIN_PASSWORD: 'pw-for-test' } });
    expect(db.data.users).toHaveLength(1);
    expect(db.data.users[0].role).toBe('fan');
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
