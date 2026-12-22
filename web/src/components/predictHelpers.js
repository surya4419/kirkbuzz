// Pure helpers for the Predict tab (Requirements 9.1, 9.4, 9.9, 10.1, 10.2, 10.4).

export const BUCKETS = Object.freeze(['0-5', '6-10', '11+']);
export const SCOPES = Object.freeze(['all', 'match']);

/** Window over numbers are 0-based; people read them 1-based ("over 5" is over index 4). */
export const overLabel = (over) => (Number.isInteger(over) ? over + 1 : null);

/** Normalise a window ({ innings, over, cycle }) or null. */
export function normaliseWindow(w) {
  if (!w || !Number.isInteger(w.innings) || !Number.isInteger(w.over)) return null;
  return { innings: w.innings, over: w.over, cycle: w.cycle ?? 1 };
}

export const sameWindow = (a, b) =>
  Boolean(a) && Boolean(b) && a.innings === b.innings && a.over === b.over && (a.cycle ?? 1) === (b.cycle ?? 1);

/** "Open for over N" while a window is open, otherwise "Locked". */
export function statusText(window, locked) {
  const w = normaliseWindow(window);
  if (!w || locked) return 'Locked';
  return `Open for over ${overLabel(w.over)}`;
}

/** Buckets can be chosen only with an open window, no existing prediction and no request in flight. */
export function canPredict({ window, locked, prediction, submitting, signedIn }) {
  return Boolean(signedIn) && Boolean(normaliseWindow(window)) && !locked && !prediction && !submitting;
}

/** Request body for POST /api/matches/:id/predictions. */
export function predictionBody(window, bucket) {
  const w = normaliseWindow(window);
  if (!w || !BUCKETS.includes(bucket)) return null;
  return { innings: w.innings, over: w.over, bucket };
}

/** Leaderboard rows for a scope from a `leaderboard` WS message. */
export function entriesFromMessage(msg, scope) {
  if (!msg || typeof msg !== 'object') return null;
  const rows = scope === 'match' ? msg.matchEntries : msg.entries;
  return Array.isArray(rows) ? rows : null;
}

/** GET /api/leaderboard path for a scope. */
export function leaderboardPath(scope, matchId) {
  return scope === 'match' ? `/leaderboard?scope=match&matchId=${encodeURIComponent(matchId)}` : '/leaderboard?scope=all';
}
