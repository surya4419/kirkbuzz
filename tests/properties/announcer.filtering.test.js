import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createAnnouncer, messagesForBall, SLOT_MS } from '../../web/src/store/announcer.js';

// Feature: krikbuzz-live, Property 37: Announcement filtering and order
// **Validates: Requirements 16.4, 16.5**

const ballArb = fc.record({
  over: fc.integer({ min: 1, max: 20 }),
  ball: fc.integer({ min: 1, max: 6 }),
  runs: fc.constantFrom(0, 1, 2, 3, 4, 5, 6),
  extras: fc.constantFrom(0, 0, 1, 2),
  wicket: fc.boolean(),
  legal: fc.boolean(),
});

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimer(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let best = null;
        for (const [id, t] of timers) if (t.at <= target && (!best || t.at < best[1].at)) best = [id, t];
        if (!best) break;
        timers.delete(best[0]);
        now = best[1].at;
        best[1].fn();
      }
      now = target;
    },
    now: () => now,
  };
}

const isAnnounceable = (b) =>
  !!b.wicket || b.runs === 4 || b.runs === 6 || (b.legal && b.ball === 6); // runs are off the bat

describe('Property 37: Announcement filtering and order', () => {
  it('Property 37: only wickets, fours, sixes and over ends yield messages', async () => {
    await fc.assert(
      fc.property(ballArb, (b) => {
        const msgs = messagesForBall(b);
        if (!isAnnounceable(b)) return msgs.length === 0;
        return msgs.length >= 1 && msgs.every((m) => /^(Wicket|Four|Six|End of over)/.test(m));
      }),
      { numRuns: 200 },
    );
  });

  it('Property 37: messages flush in arrival order, one per 1s slot, none dropped', async () => {
    await fc.assert(
      fc.property(fc.array(ballArb, { maxLength: 40 }), (balls) => {
        const t = fakeTimers();
        const got = [];
        const a = createAnnouncer({
          onMessage: (m) => got.push({ m, at: t.now() }),
          setTimer: t.setTimer,
          clearTimer: t.clearTimer,
        });
        const expected = [];
        for (const b of balls) {
          a.push(b);
          expected.push(...messagesForBall(b));
        }
        t.advance(SLOT_MS * (expected.length + 1));
        expect(got.map((g) => g.m)).toEqual(expected);
        got.forEach((g, i) => expect(g.at).toBe(i * SLOT_MS));
        expect(a.pending()).toBe(0);
        a.destroy();
      }),
      { numRuns: 100 },
    );
  });
});
