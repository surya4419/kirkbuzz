import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createSlidingLimiter } from '../../server/src/lib/limiter.js';

function makeFake() {
  let t = 0;
  return { now: () => t, set: (v) => { t = v; } };
}

// Reference model: per-key list of allowed timestamps.
function makeModel(limit, windowMs) {
  const m = new Map();
  return (key, now) => {
    const arr = (m.get(key) ?? []).filter((h) => h > now - windowMs);
    m.set(key, arr);
    if (arr.length >= limit) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000)) };
    }
    arr.push(now);
    return { allowed: true, retryAfterSec: 0 };
  };
}

const config = fc.oneof(
  fc.constant({ limit: 5, windowMs: 10_000 }),
  fc.constant({ limit: 5, windowMs: 60_000 }),
  fc.record({ limit: fc.integer({ min: 1, max: 12 }), windowMs: fc.integer({ min: 1, max: 90 }).map((s) => s * 1000) }),
);

const timeline = fc.array(
  fc.record({ dt: fc.oneof(fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 20_000 })), key: fc.constantFrom('a', 'b', 'c') }),
  { maxLength: 80 },
);

describe('Property 26: Sliding-window rate limit', () => {
  /** **Validates: Requirements 11.3, 13.10** */
  it('matches the reference model, caps allowed hits per window, and retryAfterSec is ceil seconds >= 1', async () => {
    await fc.assert(
      fc.property(config, timeline, ({ limit, windowMs }, events) => {
        const clock = makeFake();
        const lim = createSlidingLimiter({ limit, windowMs, clock });
        const model = makeModel(limit, windowMs);
        const allowedByKey = new Map();
        let now = 0;
        for (const { dt, key } of events) {
          now += dt;
          clock.set(now);
          const got = lim.check(key);
          const want = model(key, now);
          expect(got).toEqual(want);
          if (!got.allowed) expect(got.retryAfterSec).toBeGreaterThanOrEqual(1);
          if (got.allowed) {
            const list = allowedByKey.get(key) ?? [];
            list.push(now);
            allowedByKey.set(key, list);
            // at most `limit` allowed in the rolling window ending now
            expect(list.filter((h) => h > now - windowMs).length).toBeLessThanOrEqual(limit);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 11.3, 13.10** */
  it('rejects the (limit+1)th request, does not count rejections, and allows again after the window', async () => {
    await fc.assert(
      fc.property(config, fc.integer({ min: 1, max: 20 }), ({ limit, windowMs }, extra) => {
        const clock = makeFake();
        const lim = createSlidingLimiter({ limit, windowMs, clock });
        for (let i = 0; i < limit; i++) expect(lim.check('k').allowed).toBe(true);
        // other key unaffected
        expect(lim.check('other').allowed).toBe(true);
        // rejections spread over the window do not extend the lockout
        for (let i = 0; i < extra; i++) {
          clock.set(Math.min(windowMs - 1, i * 100));
          const r = lim.check('k');
          expect(r.allowed).toBe(false);
          expect(r.retryAfterSec).toBe(Math.max(1, Math.ceil((windowMs - clock.now()) / 1000)));
        }
        clock.set(windowMs);
        expect(lim.check('k').allowed).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('chat example: 5 per 10 s, 6th rejected with retryAfterSec 10, allowed after 10 s', () => {
    const clock = makeFake();
    const lim = createSlidingLimiter({ limit: 5, windowMs: 10_000, clock });
    for (let i = 0; i < 5; i++) expect(lim.check('u').allowed).toBe(true);
    expect(lim.check('u')).toEqual({ allowed: false, retryAfterSec: 10 });
    clock.set(9_500);
    expect(lim.check('u')).toEqual({ allowed: false, retryAfterSec: 1 });
    clock.set(10_000);
    expect(lim.check('u').allowed).toBe(true);
  });
});
