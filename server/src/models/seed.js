import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { systemClock } from '../lib/clock.js';
import { COLLECTION_NAMES } from './index.js';
import { loadLibrary } from '../ai/commentary.js';

const BCRYPT_ROUNDS = 10;
const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

const ROLES = ['batter', 'batter', 'batter', 'batter', 'wicketkeeper', 'allrounder', 'allrounder', 'bowler', 'bowler', 'bowler', 'bowler'];

export const FALCON_NAMES = ['Arjun Rao', 'Vikram Reddy', 'Sameer Khan', 'Kiran Patel', 'Rahul Verma', 'Naveen Kumar', 'Imran Sheikh', 'Deepak Nair', 'Manoj Singh', 'Tarun Das', 'Ravi Iyer'];
export const CHARGER_NAMES = ['Aman Joshi', 'Rohit Menon', 'Faisal Ahmed', 'Karthik Bose', 'Sanjay Gill', 'Vivek Pillai', 'Harsh Desai', 'Mohan Lal', 'Yash Thakur', 'Pranav Shah', 'Dev Malhotra'];

function buildTeam(id, name, prefix, names, matchId) {
  const players = names.map((playerName, i) => ({
    _id: `${prefix}${i + 1}`,
    matchId,
    teamId: id,
    name: playerName,
    role: ROLES[i],
    order: i + 1,
  }));
  return { team: { id, name, players: players.map((p) => p._id) }, players };
}

/** True when every one of the nine collections is empty or absent. */
export async function allCollectionsEmpty(db) {
  for (const name of COLLECTION_NAMES) {
    const count = await db.collection(name).countDocuments({}, { limit: 1 });
    if (count > 0) return false;
  }
  return true;
}

/**
 * seedIfEmpty({ db, env, clock }) -> { seeded: boolean }
 * Seeds one `demo` match, two teams of 11 players and the Admin user only
 * when all nine collections are empty or absent. Rejects when ADMIN_EMAIL or
 * ADMIN_PASSWORD is empty (checked only when seeding is about to happen).
 */
export async function seedIfEmpty({
  db = mongoose.connection.db,
  env = process.env,
  clock = systemClock,
} = {}) {
  if (!db) throw new Error('Seeding failed: no database connection');
  if (!(await allCollectionsEmpty(db))) return { seeded: false };

  if (isBlank(env.ADMIN_EMAIL) || isBlank(env.ADMIN_PASSWORD)) {
    const missing = ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].filter((n) => isBlank(env[n]));
    throw new Error(`Seeding aborted: ${missing.join(', ')} is unset or empty`);
  }

  const now = new Date(clock.now());
  const matchId = 'demo';
  const falcons = buildTeam('f', 'Hyderabad Falcons', 'f', FALCON_NAMES, matchId);
  const chargers = buildTeam('c', 'Coastal Chargers', 'c', CHARGER_NAMES, matchId);
  const passwordHash = await bcrypt.hash(String(env.ADMIN_PASSWORD), BCRYPT_ROUNDS);

  await db.collection('players').insertMany([...falcons.players, ...chargers.players]);
  await db.collection('matches').insertOne({
    _id: matchId,
    title: 'Hyderabad Falcons vs Coastal Chargers',
    teams: [falcons.team, chargers.team],
    status: 'live',
    cycle: 1,
    createdAt: now,
  });
  await db.collection('users').insertOne({
    email: String(env.ADMIN_EMAIL).trim().toLowerCase(),
    passwordHash,
    displayName: 'Admin',
    role: 'admin',
    points: 0,
    createdAt: now,
  });
  return { seeded: true };
}

/**
 * seedCommentary({ db, library }) -> { upserted: number }
 * Idempotent: upserts one `commentary` document per library key (unique `key`).
 * Independent of seedIfEmpty. Does nothing when there is no database connection.
 */
export async function seedCommentary({
  db = mongoose.connection?.db,
  library = loadLibrary(),
} = {}) {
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
