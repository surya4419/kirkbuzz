// Pure helpers for the Predict tab (spec sections 9 and 13).
export const BUCKETS = Object.freeze(['0-5', '6-10', '11+']);
export const SCOPES = Object.freeze(['all', 'match']);

/** Over numbers are 1-based everywhere, so the label is the number itself. */
export const overLabel = (over) => (Number.isInteger(over) ? over : null);

/** Normalise a window ({ innings, over, cycle?, open? }) or null. */
export function normaliseWindow(w) {
  if (!w || !Number.isInteger(w.innings) || !Number.isInteger(w.over)) return null;
  return { innings: w.innings, over: w.over, cycle: w.cycle ?? null };
}

export const sameWindow = (a, b) => Boolean(a) && Boolean(b) && a.innings === b.innings && a.over === b.over;

/** "Open for over N" while a window is open, otherwise "Locked". */
export function statusText(window, locked) {
  const w = normaliseWindow(window);
  if (!w || locked) return 'Locked';
  return `Open for over ${overLabel(w.over)}`;
}

/** "Locks when over 8 starts" under the buttons. */
export function locksText(window) {
  const w = normaliseWindow(window);
  return w ? `Locks when over ${w.over}${w.over === 1 ? ` of innings ${w.innings}` : ''} starts.` : '';
}

/** Locked-state copy: "Over 8 has started. Predict over 9." */
export function lockedText(window) {
  const w = normaliseWindow(window);
  if (!w) return 'Predictions are closed.';
  if (w.over === 1) return `Innings ${w.innings} starts soon. Predict over 1.`;
  return `Over ${w.over - 1} has started. Predict over ${w.over}.`;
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

/** Leaderboard rows for a scope from a `leaderboard` WS message ({ leaderboard, thisMatch }). */
export function entriesFromMessage(msg, scope) {
  if (!msg || typeof msg !== 'object') return null;
  const rows = scope === 'match' ? msg.thisMatch : msg.leaderboard;
  return Array.isArray(rows) ? rows : null;
}

/** GET /api/matches/:id/leaderboard path for a scope. */
export function leaderboardPath(scope, matchId) {
  return `/matches/${encodeURIComponent(matchId)}/leaderboard?scope=${scope === 'match' ? 'match' : 'all'}`;
}
