// Screen-reader announcer queue (Requirements 16.4, 16.5).
// Only wickets, fours, sixes and over ends are announced. Messages are
// delivered in arrival order, one per slot, and none are dropped.

export const SLOT_MS = 1000;

/** Pure: announcement texts for one ball, in the order they occurred. */
export function messagesForBall(ball) {
  if (!ball) return [];
  const out = [];
  // over is 1-based: the second ball of over 7 reads "6.2".
  const where = ball.over != null && ball.ball != null ? ` (${ball.over - 1}.${ball.ball})` : '';
  if (ball.wicket) out.push(`Wicket${where}`);
  // runs are off the bat, so a four hit off a no ball is announced too.
  else if (ball.runs === 4) out.push(`Four${where}`);
  else if (ball.runs === 6) out.push(`Six${where}`);
  if (ball.legal && ball.ball === 6) out.push(`End of over ${ball.over}`);
  return out;
}

/**
 * createAnnouncer({ onMessage, slotMs, setTimer, clearTimer })
 * - push(ball) / pushMessage(text) enqueue
 * - the first message is emitted at once, then one every slotMs
 * - subscribe(fn) adds a listener; onMessage is an optional initial one
 */
export function createAnnouncer({
  onMessage,
  slotMs = SLOT_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  const queue = [];
  const listeners = new Set();
  if (onMessage) listeners.add(onMessage);
  let timer = null;
  let busy = false;

  function step() {
    timer = null;
    if (queue.length === 0) {
      busy = false;
      return;
    }
    const msg = queue.shift();
    busy = true;
    for (const fn of [...listeners]) fn(msg);
    timer = setTimer(step, slotMs);
  }

  function pushMessage(text) {
    queue.push(text);
    if (!busy) step();
  }

  return {
    push(ball) {
      for (const m of messagesForBall(ball)) pushMessage(m);
    },
    pushMessage,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    pending: () => queue.length,
    destroy() {
      if (timer != null) clearTimer(timer);
      timer = null;
      busy = false;
      queue.length = 0;
      listeners.clear();
    },
  };
}
