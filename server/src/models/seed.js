import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { systemClock } from '../lib/clock.js';
import { loadLibrary } from '../ai/commentary.js';
import { CHARGERS, CHARGERS_SQUAD, FALCONS, FALCONS_SQUAD } from '../sim/roster.js';

export { FALCON_NAMES, CHARGER_NAMES } from '../sim/roster.js';

const BCRYPT_ROUNDS = 10;
export const DEMO_MATCH_ID = 'demo';

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

/** Player documents for the demo match (spec section 5: { _id, team, name, kind }). */
export function demoPlayers(matchId = DEMO_MATCH_ID) {
  const rows = (squad, teamName) =>
    squad.map((p) => ({ _id: p.id, matchId, team: teamName, name: p.name, kind: p.kind, order: p.order }));
  return [...rows(FALCONS_SQUAD, FALCONS.name), ...rows(CHARGERS_SQUAD, CHARGERS.name)];
}

/**
 * seedIfEmpty({ db, env, clock }) -> { seeded: boolean }
 * Safe to run on every boot (and twice in a row). It fills in whatever is missing:
 *  - the `demo` match (created once; its live fields are never overwritten)
 *  - the 22 players (upserted, so renamed squads are corrected)
 *  - the Admin user from ADMIN_EMAIL / ADMIN_PASSWORD (created only if that email is absent)
 * `seeded` is true when anything was created.
 */
export async function seedIfEmpty({ db = mongoose.connection.db, env = process.env, clock = systemClock } = {}) {
  if (!db) throw new Error('Seeding failed: no database connection');
  const now = new Date(clock.now());
  let seeded = false;

  const match = await db.collection('matches').updateOne(
    { _id: DEMO_MATCH_ID },
    {
      $set: { teamA: FALCONS.name, teamB: CHARGERS.name },
      $setOnInsert: { status: 'live', currentCycle: 1, lastSeq: 0, createdAt: now },
      $unset: { title: '', teams: '', cycle: '' }, // pre-contract fields
    },
    { upsert: true },
  );
  if (match.upsertedCount) seeded = true;

  const players = await db.collection('players').bulkWrite(
    demoPlayers().map(({ _id, ...doc }) => ({
      updateOne: { filter: { _id }, update: { $set: doc, $unset: { teamId: '', role: '' } }, upsert: true },
    })),
    { ordered: false },
  );
  if (players.upsertedCount) seeded = true;

  if (isBlank(env.ADMIN_EMAIL) || isBlank(env.ADMIN_PASSWORD)) {
    const missing = ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].filter((n) => isBlank(env[n]));
    throw new Error(`Seeding aborted: ${missing.join(', ')} is unset or empty`);
  }
  const email = String(env.ADMIN_EMAIL).trim().toLowerCase();
  const users = db.collection('users');
  const existing = await users.findOne({ email });
  if (!existing) {
    const passwordHash = await bcrypt.hash(String(env.ADMIN_PASSWORD), BCRYPT_ROUNDS);
    await users.insertOne({ email, passwordHash, name: 'Admin', role: 'admin', createdAt: now });
    seeded = true;
  }
  // An existing account with that email is left untouched: promoting it would give admin
  // to whoever registered it.
  return { seeded };
}

/**
 * seedCommentary({ db, library }) -> { upserted: number }
 * Idempotent: upserts one `commentary` document per library key (unique `key`).
 * Does nothing when there is no database connection.
 */
export async function seedCommentary({ db = mongoose.connection?.db, library = loadLibrary() } = {}) {
  if (!db) return { upserted: 0 };
  const ops = Object.entries(library).map(([key, lines]) => ({
    updateOne: {
      filter: { key },
      update: { $set: { lines, source: 'library' }, $setOnInsert: { key } },
      upsert: true,
    },
  }));
  if (ops.length === 0) return { upserted: 0 };
  const res = await db.collection('commentary').bulkWrite(ops, { ordered: false });
  return { upserted: res.upsertedCount ?? 0 };
}
