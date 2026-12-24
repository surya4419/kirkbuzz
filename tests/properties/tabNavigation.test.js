import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { nextTabIndex } from '../../web/src/components/Tabs.jsx';

const countArb = fc.integer({ min: 1, max: 50 });
const indexed = countArb.chain((count) =>
  fc.record({ count: fc.constant(count), current: fc.integer({ min: 0, max: count - 1 }) }),
);

describe('Property 36: Tab keyboard navigation', () => {
  /** **Validates: Requirements 16.3** */
  it('Property 36: ArrowRight moves to next with wrap from last to first', async () => {
    await fc.assert(
      fc.property(indexed, ({ count, current }) => {
        const r = nextTabIndex(current, 'ArrowRight', count);
        expect(r).toBe(current === count - 1 ? 0 : current + 1);
      }),
    );
  });

  it('Property 36: ArrowLeft moves to previous with wrap from first to last', async () => {
    await fc.assert(
      fc.property(indexed, ({ count, current }) => {
        const r = nextTabIndex(current, 'ArrowLeft', count);
        expect(r).toBe(current === 0 ? count - 1 : current - 1);
      }),
    );
  });

  it('Property 36: Home goes to 0 and End goes to count-1', async () => {
    await fc.assert(
      fc.property(indexed, ({ count, current }) => {
        expect(nextTabIndex(current, 'Home', count)).toBe(0);
        expect(nextTabIndex(current, 'End', count)).toBe(count - 1);
      }),
    );
  });

  it('Property 36: other keys leave the index unchanged and results stay in range', async () => {
    const keys = fc.oneof(
      fc.constantFrom('ArrowRight', 'ArrowLeft', 'Home', 'End', 'ArrowUp', 'Tab', 'Enter', ' ', 'a'),
      fc.string(),
    );
    await fc.assert(
      fc.property(indexed, keys, ({ count, current }, key) => {
        const r = nextTabIndex(current, key, count);
        expect(Number.isInteger(r)).toBe(true);
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThan(count);
        if (!['ArrowRight', 'Right', 'ArrowLeft', 'Left', 'Home', 'End'].includes(key)) {
          expect(r).toBe(current);
        }
      }),
    );
  });
});
