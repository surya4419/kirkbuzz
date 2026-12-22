/** Presence_Tracker: Map<socket, 'visible'|'hidden'>. */
export function createPresence() {
  const states = new Map();
  return {
    /** A new socket starts visible until it reports otherwise. */
    add(socket) {
      states.set(socket, 'visible');
    },
    setVisibility(socket, state) {
      if (!states.has(socket)) return false;
      if (state !== 'visible' && state !== 'hidden') return false;
      states.set(socket, state);
      return true;
    },
    remove(socket) {
      states.delete(socket);
    },
    count: () => states.size,
    someoneWatching() {
      for (const v of states.values()) if (v === 'visible') return true;
      return false;
    },
  };
}
