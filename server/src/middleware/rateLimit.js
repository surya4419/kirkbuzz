import { AppError } from '../lib/errors.js';

/**
 * Rate-limit middleware over a sliding limiter.
 * @param {{ limiter: ReturnType<typeof import('../lib/limiter.js').createSlidingLimiter>,
 *           keyFn: (req) => string, mode?: 'consume'|'peek' }} opts
 * mode 'consume' (default) counts every allowed request; 'peek' only checks, so the route
 * can call limiter.record(key) on failures (login: successes are never counted, Req 6.11).
 */
export function rateLimit({ limiter, keyFn, mode = 'consume' }) {
  // The limiter may be in-memory (sync) or shared through Redis (async); await covers both.
  return async (req, res, next) => {
    try {
      const key = keyFn(req);
      const result = await (mode === 'peek' ? limiter.peek(key) : limiter.check(key));
      if (result.allowed) return next();
      res.set('Retry-After', String(result.retryAfterSec));
      return next(new AppError('RATE_LIMITED', 429, 'Too many requests, try again later'));
    } catch (err) {
      return next(err);
    }
  };
}
