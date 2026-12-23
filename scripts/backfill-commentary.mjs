// Backfill empty/missing ball commentary. Idempotent. Usage:
//   node --env-file=.env scripts/backfill-commentary.mjs [--dry-run]
// Prints counts only.
import mongoose from 'mongoose';
import { connectDb } from '../server/src/models/connect.js';
import { Ball } from '../server/src/models/index.js';
import { FALCON_NAMES, CHARGER_NAMES } from '../server/src/models/seed.js';
import { loadLibrary } from '../server/src/ai/commentary.js';
import { planBackfill, chunk } from '../server/src/ai/backfill.js';

const dryRun = process.argv.includes('--dry-run');
const BATCH = 200;

const names = new Map();
FALCON_NAMES.forEach((n, i) => names.set(`f${i + 1}`, n));
CHARGER_NAMES.forEach((n, i) => names.set(`c${i + 1}`, n));

if (!process.env.MONGODB_URI) {
  console.error('MONGODB_URI is not set');
  process.exit(1);
}

let code = 0;
try {
  await connectDb(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  const balls = await Ball.find({ $or: [{ commentary: '' }, { commentary: { $exists: false } }, { commentary: null }] }).lean();
  const { ops, skipped, invalid } = planBackfill(balls, { library: loadLibrary(), names });
  let updated = 0;
  if (!dryRun) {
    for (const part of chunk(ops, BATCH)) {
      const r = await Ball.collection.bulkWrite(part, { ordered: false });
      updated += r.modifiedCount ?? 0;
    }
  }
  console.log(JSON.stringify({ dryRun, found: balls.length, planned: ops.length, updated, skipped, invalid }));
  if (invalid > 0) code = 2;
} catch (err) {
  console.error('backfill failed:', err?.name ?? 'Error');
  code = 1;
} finally {
  await mongoose.disconnect().catch(() => {});
}
process.exit(code);
