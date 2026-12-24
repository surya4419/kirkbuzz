/**
 * Leaderboard_Service (spec sections 7 and 9).
 *
 * Points are summed from scored predictions, never kept as a running counter,
 * so re-running a scoring job cannot double-count.
 *   scope 'all'   -> all-time for the match (every cycle)
 *   scope 'match' -> "this match": the current cycle only
 * Public entries are { rank, userId, name, points }; emails and hashes never leave.
 *
 * Data source (injectable):
 *   totals(matchId, cycle|null, limit) -> [{ userId, name, points, createdAt }]
 *   isKnownMatch(matchId)              -> boolean | Promise<boolean>
 *   currentCycle(matchId)              -> number | null
 */
import { AppError } from '../lib/errors.js';

export const MAX_ENTRIES = 100;
export const BROADCAST_TOP = 20;
export const COALESCE_MS = 1000;

const time = (v) => (v instanceof Date ? v.getTime() : new Date(v ?? 0).getTime() || 0);

/**
 * Sort by points desc, then signup time asc, then userId asc (a stable tie-break),
 * and assign competition ranks (ties share the lowest rank). Input is not mutated.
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
    out.push({ rank: r, userId: String(e.userId), name: e.name, points: e.points });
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
  async function getLeaderboard({ matchId, scope = 'all' } = {}) {
    const id = String(matchId ?? '');
    if (!id || !(await source.isKnownMatch(id))) throw new AppError('NOT_FOUND', 404, 'Match not found');
    const cycle = scope === 'match' ? ((await source.currentCycle?.(id)) ?? null) : null;
    if (scope === 'match' && cycle == null) return [];
    return rank(await source.totals(id, cycle, MAX_ENTRIES));
  }

  // Coalescing: at most one broadcast per COALESCE_MS; a change during the quiet
  // period schedules one trailing broadcast.
  let lastSent = -Infinity;
  let timer = null;
  const pending = new Set();

  async function send() {
    timer = null;
    const ids = [...pending];
    pending.clear();
    lastSent = now();
    for (const matchId of ids) {
      try {
        const leaderboard = (await getLeaderboard({ matchId, scope: 'all' })).slice(0, BROADCAST_TOP);
        const thisMatch = (await getLeaderboard({ matchId, scope: 'match' })).slice(0, BROADCAST_TOP);
        broadcastMessage(matchId, { type: 'leaderboard', matchId, leaderboard, thisMatch });
      } catch (err) {
        onError(err);
      }
    }
  }

  /** Call when scoring changed any points for a match. */
  function notifyPointsChanged(matchId) {
    pending.add(String(matchId));
    if (timer !== null) return;
    const wait = Math.max(0, lastSent + COALESCE_MS - now());
    if (wait === 0) send();
    else timer = setTimer(send, wait);
  }

  function stop() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    pending.clear();
  }

  return { getLeaderboard, notifyPointsChanged, stop };
}
