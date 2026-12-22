/**
 * since missing, non-integer, negative or greater than latest => latest (Req 7.15).
 * Accepts numbers or decimal-digit strings.
 */
export function normaliseSince(raw, latest) {
  let n;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && /^\d{1,15}$/.test(raw)) n = Number(raw);
  else return latest;
  if (!Number.isSafeInteger(n) || n < 0 || n > latest) return latest;
  return n;
}

/**
 * Pure model of the replay: the Seq values sent to a client are the stored backlog
 * (seq > since, ascending) followed by live arrivals not already sent.
 * Returns the balls to send, strictly ascending and duplicate-free.
 */
export function replayPlan({ since, latest, ballsInStore = [], liveArrivals = [] }) {
  const start = normaliseSince(since, latest);
  const out = [];
  let last = start;
  const byAsc = (a, b) => a.seq - b.seq;
  for (const b of [...ballsInStore].sort(byAsc)) {
    if (b.seq > last) {
      out.push(b);
      last = b.seq;
    }
  }
  for (const b of liveArrivals) {
    if (b.seq > last) {
      out.push(b);
      last = b.seq;
    }
  }
  return out;
}
