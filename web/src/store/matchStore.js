// Pure match ball store (Requirements 8.1, 8.3, 8.5). No DOM access.
//
// ingest(ball) -> 'discarded' | 'appended' | 'gap'
//   seq <= lastSeq      : discarded, nothing changes
//   seq === lastSeq + 1 : appended (and any held contiguous balls follow)
//   seq  > lastSeq + 1  : 'gap'. The ball is held aside, the stored balls and lastSeq stay unchanged.
// merge(balls) -> number of balls appended. Holds the given balls with any held ones and applies
//   them in ascending order only when they fill every Seq from lastSeq + 1 to the highest held Seq.
//   Otherwise the stored balls and lastSeq stay unchanged.
// missing() -> ascending Seqs absent between lastSeq + 1 and the highest held Seq ([] when no gap).

// startSeq: the store begins as if every ball up to startSeq was already seen, so a fresh
// page load does not ask for (or gap-fill) history from seq 1.
export function createMatchStore({ startSeq = 0 } = {}) {
  let lastSeq = Number.isSafeInteger(startSeq) && startSeq > 0 ? startSeq : 0;
  const balls = [];
  const held = new Map(); // seq -> ball, all with seq > lastSeq + 1 at hold time
  const listeners = new Set();

  const notify = () => {
    for (const l of [...listeners]) l();
  };

  const isBall = (b) => b && Number.isInteger(b.seq) && b.seq > 0;

  function heldMax() {
    let m = 0;
    for (const s of held.keys()) if (s > m) m = s;
    return m;
  }

  function missing() {
    const max = heldMax();
    const out = [];
    for (let s = lastSeq + 1; s <= max; s++) if (!held.has(s)) out.push(s);
    return out;
  }

  function drain() {
    let n = 0;
    while (held.has(lastSeq + 1)) {
      const b = held.get(lastSeq + 1);
      held.delete(lastSeq + 1);
      balls.push(b);
      lastSeq += 1;
      n += 1;
    }
    return n;
  }

  function ingest(ball) {
    if (!isBall(ball) || ball.seq <= lastSeq) return 'discarded';
    if (ball.seq === lastSeq + 1) {
      balls.push(ball);
      lastSeq = ball.seq;
      drain(); // release held balls that are now contiguous
      notify();
      return 'appended';
    }
    held.set(ball.seq, ball);
    return 'gap';
  }

  function merge(incoming) {
    const before = lastSeq;
    for (const b of incoming || []) {
      if (isBall(b) && b.seq > lastSeq && !held.has(b.seq)) held.set(b.seq, b);
    }
    // Atomic: apply only when no Seq is missing, so a failed fill changes nothing.
    if (missing().length > 0) return 0;
    drain();
    const added = lastSeq - before;
    if (added > 0) notify();
    return added;
  }

  return {
    get lastSeq() {
      return lastSeq;
    },
    get balls() {
      return balls.slice();
    },
    ingest,
    merge,
    missing,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
