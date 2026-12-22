/**
 * Injectable clock. A clock is an object with now() -> epoch milliseconds.
 */

export const systemClock = { now: () => Date.now() };

/** Manually advanced clock for tests. */
export function createFakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    set(value) {
      t = value;
    },
    advance(ms) {
      t += ms;
      return t;
    },
  };
}
