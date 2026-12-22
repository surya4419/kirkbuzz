/**
 * Match_Queue: per-match serial execution (Req 3.11).
 * Tasks for one matchId run strictly one at a time, in submission order.
 * A rejected task rejects only its own result and never blocks the chain.
 */
export function createMatchQueue() {
  /** @type {Map<string, Promise<void>>} */
  const tails = new Map();

  return {
    /**
     * @param {string} matchId
     * @param {(ctx: { matchId: string }) => any} task
     * @returns {Promise<any>} the task's own result (or rejection)
     */
    run(matchId, task) {
      const prev = tails.get(matchId) ?? Promise.resolve();
      const result = prev.then(
        () => task({ matchId }),
        () => task({ matchId }),
      );
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      tails.set(matchId, tail);
      tail.then(() => {
        if (tails.get(matchId) === tail) tails.delete(matchId);
      });
      return result;
    },
  };
}
