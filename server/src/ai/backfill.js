// Pure helpers for scripts/backfill-commentary.mjs (no I/O).
import { selectLine } from './commentary.js';
import { validateLine } from './validator.js';
import { createSeededRng } from '../lib/rng.js';
import { contractSource, dismissalType } from '../sim/record.js';

/** Stored record -> the engine-shaped ball that commentary selection expects (ids, string dismissal). */
export const engineView = (b) => ({
  ...b,
  batter: b.batterId ?? b.batter,
  nonStriker: b.nonStrikerId ?? b.nonStriker,
  bowler: b.bowlerId ?? b.bowler,
  dismissal: dismissalType(b),
});

/** FNV-1a 32-bit hash of a string, used to seed a per-ball rng. */
export function hashSeed(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export const hasNoCommentary = (ball) => typeof ball?.commentary !== 'string' || ball.commentary === '';

/**
 * Compute a validated line for one ball, deterministic in (matchId, seq).
 * Falls back from library to template if the library line fails validation.
 * @returns {{ text: string, source: 'library' | 'template' } | null}
 */
export function backfillLine(ball, { library, names }) {
  const squadNames = [...names.values()];
  const make = (lib) =>
    selectLine({
      ball: engineView(ball),
      library: lib,
      templates: names,
      rng: createSeededRng(hashSeed(`${ball.matchId}:${ball.seq}`)),
    });
  let r = make(library);
  if (validateLine(r.text, { squadNames }).ok) return { text: r.text, source: r.source };
  r = make({});
  if (validateLine(r.text, { squadNames }).ok) return { text: r.text, source: 'template' };
  return null;
}

/** Build bulkWrite ops for balls lacking commentary; counts of skipped/invalid. */
export function planBackfill(balls, ctx) {
  const ops = [];
  let skipped = 0;
  let invalid = 0;
  for (const ball of balls) {
    if (!hasNoCommentary(ball)) {
      skipped++;
      continue;
    }
    const line = backfillLine(ball, ctx);
    if (!line) {
      invalid++;
      continue;
    }
    ops.push({
      updateOne: {
        filter: { _id: ball._id, $or: [{ commentary: '' }, { commentary: { $exists: false } }] },
        update: { $set: { commentary: line.text, commentarySource: contractSource(line.source), commentaryOrigin: line.source } },
      },
    });
  }
  return { ops, skipped, invalid };
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
