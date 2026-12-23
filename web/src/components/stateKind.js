/**
 * Maps a fetch status to a StateView kind (or null when the data should render).
 * @param {{loading?:boolean, error?:unknown, count?:number}} s
 */
export function fetchStateKind({ loading, error, count }) {
  if (loading) return 'loading';
  if (error) return 'error';
  if (count === 0) return 'empty';
  return null;
}

/** Connection banner kind from the ws client state and caught-up flag. */
export function connectionKind(conn, caughtUp) {
  if (conn !== 'connected') return 'reconnecting';
  return caughtUp ? 'caught-up' : null;
}

/** Parses a Retry-After header value (seconds) into a positive integer, or null. */
export function retrySeconds(v) {
  const n = Math.ceil(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
}
