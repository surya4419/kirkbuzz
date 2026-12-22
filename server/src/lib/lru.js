/** Small LRU cache backed by Map insertion order. */
export function createLru(capacity = 1000) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > capacity) map.delete(map.keys().next().value);
    },
    has: (key) => map.has(key),
    get size() {
      return map.size;
    },
  };
}
