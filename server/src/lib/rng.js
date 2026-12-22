/**
 * Injectable random source. An rng is a function returning a float in [0, 1).
 */

/** Deterministic rng (mulberry32) for tests and reproducible runs. */
export function createSeededRng(seed = 1) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Production rng. */
export const systemRng = () => Math.random();

/** Integer in [min, max] inclusive. */
export function randomInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}
