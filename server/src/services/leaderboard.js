/**
 * Leaderboard_Service (Req 10).
 *
 * Public entry fields are only { rank, userId, displayName, points }; emails and
 * password hashes never leave this module.
 *
 * Data source (injectable):
 *   allTime(limit)           -> [{ userId, displayName, points, createdAt }] users by points
 *   matchTotals(matchId, n)  -> [{ userId, displayName, points, createdAt }] summed prediction points (> 0)
 *   isKnownMatch(matchId)    -> boolean | Promise<boolean>
 */
import { AppError } from '../lib/errors.js';

export const MAX_ENTRIES = 100;
export const BROADCAST_TOP = 20;
export const COALESCE_MS = 1000;

const time = (v) => (v instanceof Date ? v.getTime() : new Date(v ?? 0).getTime() || 0);

/**
 * Sort by points desc, createdAt asc, userId asc and assign competition ranks
 * (ties share the lowest rank number). Returns at most 100 entries; input is not mutated.
 */
export function rank(entries, limit = MAX_ENTRIES) {
  const sorted = [...entries].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    const dt = time(a.createdAt) - time(b.createdAt);
    if (dt !== 0) return dt;
    const ua = String(a.userId);
    const ub = String(b.userId);
    return ua < ub ? -1 : ua > ub ? 1 : 0;
  });
  const out = [];
  let prevPoints = null;
  let prevRank = 0;
  sorted.forEach((e, i) => {
    const r = e.points === prevPoints ? prevRank : i + 1;
    prevPoints = e.points;
    prevRank = r;
    out.push({ rank: r, userId: String(e.userId), displayName: e.displayName, points: e.points });
  });
  return out.slice(0, limit);
}

export function createLeaderboardService({
  source,
  broadcastMessage = () => {},
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
  onError = (err) => console.error('[leaderboard]', err),
}) {
  async function getLeaderboard({ scope = 'all', matchId } = {}) {
    if (scope === 'match') {
      if (!matchId || !(await source.isKnownMatch(String(matchId)))) {
        throw new AppError('NOT_FOUND', 404, 'Match not found');
      }
      const rows = await source.matchTotals(String(matchId), MAX_ENTRIES);
      return rank(rows.filter((r) => r.points > 0));
    }
    return rank(await source.allTime(MAX_ENTRIES));
  }

  // Coalescing: at most one broadcast per COALESCE_MS; a change during the
  // quiet period schedules one trailing broadcast (<= 1 s later, inside 2 s).
  let lastSent = -Infinity;
  let timer = null;
  const pending = new Set();

  async function send() {
    timer = null;
    const ids = [...pending];
    pending.clear();
    lastSent = now();
    try {
      const all = (await getLeaderboard({ scope: 'all' })).slice(0, BROADCAST_TOP);
      for (const matchId of ids) {
        const matchEntries = (await getLeaderboard({ scope: 'match', matchId })).slice(0, BROADCAST_TOP);
        broadcastMessage(matchId, { type: 'leaderboard', matchId, entries: all, matchEntries });
      }
    } catch (err) {
      onError(err);
    }
  }

  /** Call when scoring changed any user's points for a match. */
  function notifyPointsChanged(matchId) {
    pending.add(String(matchId));
    if (timer !== null) return;
    const wait = Math.max(0, lastSent + COALESCE_MS - now());
    if (wait === 0) {
      send();
    } else {
      timer = setTimer(send, wait);
    }
  }

  function stop() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    pending.clear();
  }

  return { getLeaderboard, notifyPointsChanged, stop };
}
