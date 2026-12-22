import { systemClock } from './clock.js';

/**
 * Sliding-window limiter keyed by string.
 * check(key): records a hit and allows it if fewer than `limit` hits are in the window.
 *   Rejected checks are not recorded, so they never extend the lockout.
 * peek(key): same decision without recording (for failure-only counting, e.g. login).
 * record(key): records a hit unconditionally.
 * reset(key): clears a key.
 */
export function createSlidingLimiter({ limit, windowMs, clock = systemClock }) {
  const hits = new Map(); // key -> ascending array of timestamps

  function prune(key, now) {
    const arr = hits.get(key);
    if (!arr) return null;
    const cutoff = now - windowMs;
    let i = 0;
    while (i < arr.length && arr[i] <= cutoff) i++;
    if (i > 0) arr.splice(0, i);
    if (arr.length === 0) {
      hits.delete(key);
      return null;
    }
    return arr;
  }

  function decide(key, now) {
    const arr = prune(key, now);
    if (arr && arr.length >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  return {
    check(key) {
      const now = clock.now();
      const result = decide(key, now);
      if (result.allowed) {
        const arr = hits.get(key);
        if (arr) arr.push(now);
        else hits.set(key, [now]);
      }
      return result;
    },
    peek(key) {
      return decide(key, clock.now());
    },
    record(key) {
      const now = clock.now();
      const arr = prune(key, now);
      if (arr) arr.push(now);
      else hits.set(key, [now]);
    },
    reset(key) {
      hits.delete(key);
    },
  };
}
