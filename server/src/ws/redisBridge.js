import { randomUUID } from 'node:crypto';

export const EVENTS_CHANNEL = 'krikbuzz:events';
export const LOCK_KEY = 'krikbuzz:sim-lock';
export const LOCK_TTL_MS = 30_000;
export const LOCK_RENEW_MS = 10_000;
export const LOCK_POLL_MS = 10_000;
export const RETRY_MS = 5_000;

// Compare-and-extend / compare-and-delete: only the holder's token matches.
const RENEW_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/**
 * Default client factory. The Redis module is imported here, only when a bridge
 * is created (i.e. REDIS_URL is set). Reconnects every 5 s; commands fail fast
 * while disconnected so callers can fall back to local broadcast.
 */
export async function createNodeRedisClient(url) {
  const { createClient } = await import('redis');
  return createClient({
    url,
    disableOfflineQueue: true,
    socket: { reconnectStrategy: () => RETRY_MS },
  });
}

/**
 * Redis bridge: event pub/sub plus the simulator lock.
 *
 * `createClient(url)` (sync or async) must return a node-redis-like client:
 * connect, duplicate, publish, subscribe, set(key, val, {NX, PX}), eval(script, {keys, arguments}),
 * on, quit. Injectable so tests can use a fake.
 */
export function createRedisBridge({
  url,
  createClient = createNodeRedisClient,
  instanceId = randomUUID(),
  log = console,
  timers = { setTimeout, clearTimeout },
  now = () => Date.now(),
  onAcquired = () => {},
  onLost = () => {},
  lockTtlMs = LOCK_TTL_MS,
  renewMs = LOCK_RENEW_MS,
  pollMs = LOCK_POLL_MS,
  retryMs = RETRY_MS,
} = {}) {
  const handlers = new Set();
  let pub = null;
  let sub = null;
  let stopped = true;
  let holder = false;
  let lastRenewAt = 0;
  let lockTimer = null;
  let connectTimer = null;
  let subscribed = false;
  let pubDown = false;
  let subDown = false;

  const isReady = (c) => c && c.isReady !== false;

  function watch(client, kind) {
    client.on?.('error', (err) => {
      const was = kind === 'pub' ? pubDown : subDown;
      if (kind === 'pub') pubDown = true;
      else subDown = true;
      if (!was) log.error?.(`[redis] ${kind} connection error, retrying every ${retryMs / 1000}s:`, err?.message ?? err);
      if (kind === 'sub') subscribed = false;
    });
    client.on?.('ready', () => {
      const was = kind === 'pub' ? pubDown : subDown;
      if (kind === 'pub') pubDown = false;
      else subDown = false;
      if (was) log.warn?.(`[redis] ${kind} connection restored`);
    });
  }

  async function subscribeOnce() {
    if (subscribed || !sub) return;
    await sub.subscribe(EVENTS_CHANNEL, (raw) => {
      let env;
      try {
        env = JSON.parse(raw);
      } catch {
        return;
      }
      for (const h of [...handlers]) {
        try {
          h(env);
        } catch (err) {
          log.error?.('[redis] handler failed:', err?.message ?? err);
        }
      }
    });
    subscribed = true;
  }

  /** Connect both clients; on failure retry every retryMs. */
  async function connect() {
    connectTimer = null;
    if (stopped) return;
    try {
      if (!pub) {
        pub = await createClient(url);
        watch(pub, 'pub');
      }
      if (!sub) {
        sub = typeof pub.duplicate === 'function' ? pub.duplicate() : await createClient(url);
        watch(sub, 'sub');
      }
      if (pub.isOpen !== true) await pub.connect();
      if (sub.isOpen !== true) await sub.connect();
      await subscribeOnce();
      pubDown = subDown = false;
      if (!lockTimer && !stopped) lockTimer = timers.setTimeout(lockTick, 0);
    } catch (err) {
      if (stopped) return;
      log.error?.(`[redis] connect failed, retrying in ${retryMs / 1000}s:`, err?.message ?? err);
      connectTimer = timers.setTimeout(connect, retryMs);
    }
  }

  /** Publish a message. Resolves true when sent; false when Redis is unavailable (caller falls back to local). */
  async function publish(matchId, message, kind = 'msg') {
    if (!isReady(pub) || pubDown) return false;
    try {
      await pub.publish(EVENTS_CHANNEL, JSON.stringify({ from: instanceId, kind, matchId, message }));
      return true;
    } catch (err) {
      if (!pubDown) log.error?.('[redis] publish failed, serving local clients only:', err?.message ?? err);
      return false;
    }
  }

  /** Register a handler for every envelope { from, kind, matchId, message }, own publishes included. */
  function onMessage(handler) {
    handlers.add(handler);
    return () => handlers.delete(handler);
  }

  async function acquire() {
    if (!isReady(pub)) return false;
    try {
      const ok = await pub.set(LOCK_KEY, instanceId, { NX: true, PX: lockTtlMs });
      if (ok) {
        holder = true;
        lastRenewAt = now();
      }
      return Boolean(ok);
    } catch (err) {
      log.error?.('[redis] lock acquire failed:', err?.message ?? err);
      return false;
    }
  }

  /** Extend the lock only if we still hold it. true = renewed, false = lost, throws on Redis error. */
  async function renew() {
    const res = await pub.eval(RENEW_SCRIPT, { keys: [LOCK_KEY], arguments: [instanceId, String(lockTtlMs)] });
    if (Number(res) === 1) {
      lastRenewAt = now();
      return true;
    }
    return false;
  }

  async function release() {
    const was = holder;
    holder = false;
    if (!was || !isReady(pub)) return false;
    try {
      return Number(await pub.eval(RELEASE_SCRIPT, { keys: [LOCK_KEY], arguments: [instanceId] })) === 1;
    } catch {
      return false; // expires on its own
    }
  }

  async function lose() {
    if (!holder) return;
    holder = false;
    try {
      await onLost();
    } catch (err) {
      log.error?.('[redis] onLost failed:', err?.message ?? err);
    }
  }

  /** One lock cycle: holders renew, standbys try to acquire. */
  async function lockTick() {
    lockTimer = null;
    if (stopped) return;
    if (holder) {
      try {
        if (!(await renew())) {
          log.warn?.('[redis] simulator lock lost');
          await lose();
        }
      } catch (err) {
        log.error?.('[redis] lock renew failed:', err?.message ?? err);
        // Cannot confirm; once the TTL has elapsed another instance may hold it.
        if (now() - lastRenewAt >= lockTtlMs) await lose();
      }
    } else if (await acquire()) {
      try {
        await onAcquired();
      } catch (err) {
        log.error?.('[redis] onAcquired failed:', err?.message ?? err);
      }
    }
    if (!stopped) lockTimer = timers.setTimeout(lockTick, holder ? renewMs : pollMs);
  }

  async function start() {
    if (!stopped) return;
    stopped = false;
    // Resolves once connected; with a real client it may stay pending while Redis is down, so don't block startup on it.
    await connect();
  }

  async function stop() {
    stopped = true;
    if (lockTimer) timers.clearTimeout(lockTimer);
    if (connectTimer) timers.clearTimeout(connectTimer);
    lockTimer = connectTimer = null;
    await release();
    for (const c of [sub, pub]) {
      try {
        if (c?.isOpen !== false) await c?.quit?.();
      } catch {
        /* ignore */
      }
    }
    pub = sub = null;
    subscribed = false;
  }

  return {
    instanceId,
    start,
    stop,
    publish,
    onMessage,
    lock: { acquire, renew, release, isHolder: () => holder },
    lockTick,
  };
}
