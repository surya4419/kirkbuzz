import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createPresence } from '../../server/src/ws/presence.js';

const op = fc.oneof(
  fc.record({ t: fc.constant('add'), id: fc.integer({ min: 0, max: 5 }) }),
  fc.record({
    t: fc.constant('vis'),
    id: fc.integer({ min: 0, max: 5 }),
    s: fc.constantFrom('visible', 'hidden'),
  }),
  fc.record({ t: fc.constant('rm'), id: fc.integer({ min: 0, max: 5 }) }),
);

describe('Property 19: Presence', () => {
  /** **Validates: Requirements 8.11** */
  it('Property 19: someoneWatching is true iff any connected socket is visible', async () => {
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 60 }), (ops) => {
        const p = createPresence();
        const socks = Array.from({ length: 6 }, () => ({}));
        const model = new Map();
        for (const o of ops) {
          const s = socks[o.id];
          if (o.t === 'add') {
            p.add(s);
            model.set(o.id, 'visible');
          } else if (o.t === 'vis') {
            p.setVisibility(s, o.s);
            if (model.has(o.id)) model.set(o.id, o.s);
          } else {
            p.remove(s);
            model.delete(o.id);
          }
          expect(p.someoneWatching()).toBe([...model.values()].includes('visible'));
          expect(p.count()).toBe(model.size);
        }
      }),
    );
  });

  it('Property 19: new socket starts visible and disconnect removes it', () => {
    const p = createPresence();
    const s = {};
    expect(p.someoneWatching()).toBe(false);
    p.add(s);
    expect(p.someoneWatching()).toBe(true);
    p.remove(s);
    expect(p.someoneWatching()).toBe(false);
    expect(p.count()).toBe(0);
  });
});
