// Deterministic bowler selection (Req 2.10, 2.11, 2.15).
import { MAX_BOWLER_BALLS } from './state.js';

/**
 * Pick the bowler for the next over.
 * Eligible: fewer than 24 legal balls and not state.prevOverBowler.
 * Rotation: walk the bowlers in registration order, starting after
 * prevOverBowler (or after the current bowler when prevOverBowler is unset),
 * and take the first eligible one.
 * The caller sets prevOverBowler to the bowler who just finished the over.
 *
 * @returns {{ ok: true, bowler: string } | { ok: false, reason: 'NO_BOWLER_AVAILABLE' }}
 */
export function selectBowler(state) {
  const ids = Object.keys(state.bowlers ?? {});
  const prev = state.prevOverBowler ?? null;
  const anchor = prev ?? state.bowler ?? null;
  const start = anchor === null ? -1 : ids.indexOf(anchor);

  for (let i = 1; i <= ids.length; i++) {
    const id = ids[(((start + i) % ids.length) + ids.length) % ids.length];
    if (id === prev) continue;
    if (state.bowlers[id].legalBalls >= MAX_BOWLER_BALLS) continue;
    return { ok: true, bowler: id };
  }
  return { ok: false, reason: 'NO_BOWLER_AVAILABLE' };
}
