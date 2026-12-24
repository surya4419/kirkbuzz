import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import fs from 'node:fs';
import vm from 'node:vm';

// The file is a plain script (UMD-style, loaded by importScripts); evaluate it like a worker would.
const sandbox = { URL };
sandbox.self = sandbox;
vm.runInNewContext(
  fs.readFileSync(new URL('../../web/public/offline-cache-policy.js', import.meta.url), 'utf8'),
  sandbox,
);
const policy = sandbox.KrikbuzzOfflineCache;
const { touch, scorecardMatchId, isNeverCached, staleCacheNames, MAX_MATCHES } = policy;

const idArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/);
const smallIdArb = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n');

// Reference model: distinct ids by last view, most recent last, keep newest `max`.
function refModel(views, max) {
  const lastIdx = new Map();
  views.forEach((v, i) => lastIdx.set(v, i));
  const distinct = [...lastIdx.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  const cut = Math.max(0, distinct.length - max);
  return { order: distinct.slice(cut), evicted: distinct.slice(0, cut) };
}

describe('offline cache properties', () => {
  // Feature: krikbuzz-live, Property 39: Offline scorecard cache keeps the 10 most recently viewed
  // **Validates: Requirements 17.2**
  it('Property 39: touch matches the reference model for any view sequence', async () => {
    expect(MAX_MATCHES).toBe(10);
    await fc.assert(
      fc.property(fc.array(smallIdArb, { maxLength: 60 }), (views) => {
        let order = [];
        const allEvicted = [];
        for (const v of views) {
          const r = touch(order, v, MAX_MATCHES);
          order = r.order;
          allEvicted.push(...r.evicted);
          expect(order.length).toBeLessThanOrEqual(MAX_MATCHES);
          expect(new Set(order).size).toBe(order.length);
          expect(order[order.length - 1]).toBe(v);
        }
        const ref = refModel(views, MAX_MATCHES);
        expect(order).toEqual(ref.order);
        // Every id that is no longer retained was evicted at some point; retained ids are not
        // evicted unless they were re-viewed afterwards (re-viewed ids are re-added).
        for (const id of order) expect(ref.evicted).not.toContain(id);
        for (const id of ref.evicted) expect(allEvicted).toContain(id);
      }),
      { numRuns: 300 },
    );
  });

  // Feature: krikbuzz-live, Property 39: Offline scorecard cache keeps the 10 most recently viewed
  // **Validates: Requirements 17.2**
  it('Property 39: touch with arbitrary max, evicted are exactly the least recently viewed; inputs not mutated', async () => {
    await fc.assert(
      fc.property(fc.array(smallIdArb, { maxLength: 40 }), fc.integer({ min: 1, max: 14 }), smallIdArb, (views, max, extra) => {
        let order = [];
        for (const v of views) order = touch(order, v, max).order;
        expect(order).toEqual(refModel(views, max).order);

        const before = order.slice();
        const r = touch(order, extra, max);
        expect(order).toEqual(before);
        const ref = refModel([...views, extra], max);
        expect(r.order).toEqual(ref.order);
        // evicted this step: previously held ids (excluding extra) no longer in new order
        const expectedEvicted = before.filter((x) => x !== extra && !ref.order.includes(x));
        expect(r.evicted).toEqual(expectedEvicted);
        // evicted are the oldest of the prior order
        expect(r.evicted).toEqual(before.filter((x) => x !== extra).slice(0, r.evicted.length));
      }),
      { numRuns: 300 },
    );
  });

  // Feature: krikbuzz-live, Property 39: Offline scorecard cache keeps the 10 most recently viewed
  // **Validates: Requirements 17.2**
  it('Property 39: scorecardMatchId matches only /api/matches/:id', async () => {
    await fc.assert(
      fc.property(idArb, fc.constantFrom('balls', 'chat', 'summary', 'predictions', 'x/y'), (id, sub) => {
        expect(scorecardMatchId(`/api/matches/${id}`)).toBe(id);
        expect(scorecardMatchId(`http://example.com/api/matches/${id}?x=1`)).toBe(id);
        expect(scorecardMatchId(`/api/matches/${id}/${sub}`)).toBeNull();
        expect(scorecardMatchId(`/api/matches/${id}/${sub}/more`)).toBeNull();
        expect(scorecardMatchId(`/other/api/matches/${id}`)).toBeNull();
      }),
      { numRuns: 200 },
    );
    expect(scorecardMatchId('/api/matches')).toBeNull();
    expect(scorecardMatchId('/api/matches/')).toBeNull();
  });

  // Feature: krikbuzz-live, Property 39: Offline scorecard cache keeps the 10 most recently viewed
  // **Validates: Requirements 17.2**
  it('Property 39: isNeverCached rejects non-GET, auth header and sensitive paths', async () => {
    const sensitive = ['/api/auth/login', '/api/auth', '/api/chat', '/api/chat/m1', '/api/predictions', '/api/predictions/x', '/api/me', '/api/me/x', '/ws', '/ws/'];
    const cacheable = ['/api/matches', '/api/matches/m1', '/', '/index.html', '/assets/app.js', '/api/authors', '/wsx'];
    await fc.assert(
      fc.property(
        fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'),
        fc.boolean(),
        fc.constantFrom(...sensitive, ...cacheable),
        (method, auth, path) => {
          const expected = method !== 'GET' || auth || sensitive.includes(path);
          expect(isNeverCached(method, path, 'http://localhost', auth)).toBe(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Feature: krikbuzz-live, Property 39: Offline scorecard cache keeps the 10 most recently viewed
  // **Validates: Requirements 17.2**
  it('Property 39: staleCacheNames returns only old krikbuzz-* names', async () => {
    const current = [policy.SHELL_CACHE, policy.SCORECARD_CACHE];
    await fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.string({ maxLength: 12 }), fc.string({ maxLength: 8 }).map((s) => 'krikbuzz-' + s), fc.constantFrom(...current)), { maxLength: 20 }),
        (names) => {
          const input = names.slice();
          const out = staleCacheNames(names);
          expect(names).toEqual(input);
          expect(out).toEqual(names.filter((n) => n.startsWith('krikbuzz-') && !current.includes(n)));
        },
      ),
      { numRuns: 200 },
    );
  });
});
