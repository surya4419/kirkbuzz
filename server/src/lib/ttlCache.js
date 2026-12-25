/**
 * Memoise an async lookup for `ttlMs` per key, capped at `max` keys (oldest evicted).
 * Used for hot reads that rarely change (user by id, match exists), so a request does
 * not pay a database round trip each time. A rejected lookup is not cached.
 */
export function cached(fn, { ttlMs = 30_000, max = 5000, now = () => Date.now() } = {}) {
  const entries = new Map(); // key -> { at, value: Promise }
  const wrapped = (key) => {
    const k = String(key);
    const hit = entries.get(k);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    const value = Promise.resolve(fn(key));
    entries.delete(k);
    entries.set(k, { at: now(), value });
    while (entries.size > max) entries.delete(entries.keys().next().value);
    value.catch(() => entries.delete(k));
    return value;
  };
  wrapped.invalidate = (key) => entries.delete(String(key));
  return wrapped;
}
