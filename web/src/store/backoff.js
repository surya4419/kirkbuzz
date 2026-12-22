// Pure reconnect backoff (Requirement 8.6). Returns seconds.
export const BACKOFF_BASE_S = 0.5;
export const BACKOFF_CAP_S = 10;
export const BACKOFF_JITTER = 0.2;

/**
 * @param {number} attempt zero-based failed-attempt count
 * @param {number} rand value in [0, 1], e.g. Math.random()
 * @returns {number} delay in seconds: clamp(0.5 * 2^attempt, 0.5, 10) * (1 + (rand*2-1)*0.2)
 */
export function backoffDelay(attempt, rand = Math.random()) {
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const base = Math.min(Math.max(BACKOFF_BASE_S * 2 ** Math.min(n, 30), BACKOFF_BASE_S), BACKOFF_CAP_S);
  const r = Math.min(Math.max(Number.isFinite(rand) ? rand : 0.5, 0), 1);
  return base * (1 + (r * 2 - 1) * BACKOFF_JITTER);
}
