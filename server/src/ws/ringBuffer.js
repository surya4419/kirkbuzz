export const RING_CAPACITY = 500;

/** Array-backed circular buffer of balls (ascending, gapless seq) for one match. */
export function createRingBuffer(capacity = RING_CAPACITY) {
  const items = new Array(capacity);
  let start = 0;
  let size = 0;

  const at = (i) => items[(start + i) % capacity];

  return {
    push(ball) {
      if (size < capacity) {
        items[(start + size) % capacity] = ball;
        size += 1;
      } else {
        items[start] = ball; // discard the oldest
        start = (start + 1) % capacity;
      }
    },
    size: () => size,
    latestSeq: () => (size === 0 ? null : at(size - 1).seq),
    /** The newest ball, or null. */
    latest: () => (size === 0 ? null : at(size - 1)),
    oldestSeq: () => (size === 0 ? null : at(0).seq),
    /** Balls with seq > n, ascending; null when the buffer cannot cover n + 1. */
    since(n) {
      if (size === 0) return null;
      if (n + 1 < at(0).seq) return null;
      const out = [];
      for (let i = 0; i < size; i++) {
        const b = at(i);
        if (b.seq > n) out.push(b);
      }
      return out;
    },
  };
}

/** Fill a ring buffer with the last `capacity` stored balls of a match. */
export async function fillRingBuffer(ring, store, matchId, capacity = RING_CAPACITY) {
  const balls = await store.lastBalls(matchId, capacity);
  for (const b of balls) ring.push(b);
  return ring;
}
