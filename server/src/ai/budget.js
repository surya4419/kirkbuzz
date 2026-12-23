import { AiUsage } from '../models/index.js';
import { systemClock } from '../lib/clock.js';

/** UTC calendar day key, YYYY-MM-DD, for an epoch-ms timestamp. */
export function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

/** Default store backed by the aiUsage collection ({ _id: day, count }). */
export function createMongoUsageStore(model = AiUsage) {
  return {
    get: async (day) => (await model.findById(day).lean())?.count ?? 0,
    inc: async (day) => {
      await model.updateOne({ _id: day }, { $inc: { count: 1 }, $set: { updatedAt: new Date() } }, { upsert: true });
    },
  };
}

/**
 * AI_Budget (Req 12.10, 12.11). `store` is { get(day) -> count, inc(day) }.
 * The per-day count is loaded once from the store, then reserved synchronously
 * (no await between the check and the increment), so concurrent callers can
 * never exceed the cap. record() persists exactly one increment per call.
 */
export function createBudget({ cap, store = createMongoUsageStore(), clock = systemClock, onError } = {}) {
  const counts = new Map(); // day -> Promise<{ n: number }>

  const load = (day) => {
    if (!counts.has(day)) {
      counts.set(
        day,
        Promise.resolve(store.get(day)).then(
          (n) => ({ n: Number(n) || 0 }),
          (err) => {
            counts.delete(day); // retry on next call
            throw err;
          },
        ),
      );
    }
    return counts.get(day);
  };

  return {
    dayKey: () => dayKey(clock.now()),
    async tryReserve(day = dayKey(clock.now())) {
      let slot;
      try {
        slot = await load(day);
      } catch (err) {
        onError?.(err);
        return false; // cannot verify the budget: do not spend
      }
      if (slot.n >= cap) return false;
      slot.n += 1;
      return true;
    },
    async record(day = dayKey(clock.now())) {
      try {
        await store.inc(day);
      } catch (err) {
        onError?.(err);
      }
    },
  };
}
