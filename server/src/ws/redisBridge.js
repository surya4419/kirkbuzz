import { randomUUID } from 'node:crypto';

export const EVENTS_CHANNEL = 'krikbuzz:events';
export const RPC_CHANNEL = 'krikbuzz:rpc';
export const VIEWERS_KEY = 'krikbuzz:viewers';
export const VIEWER_TTL_MS = 20_000; // an instance's viewer report counts for this long
export const RPC_TIMEOUT_MS = 5_000;
export const LOCK_KEY = 'krikbuzz:sim-lock';
// A crashed holder's lock expires after LOCK_TTL_MS; a standby checks every LOCK_POLL_MS,
// so the match resumes within about 12 s. A clean shutdown releases it at once.
export const LOCK_TTL_MS = 10_000;
export const LOCK_RENEW_MS = 3_000;
export const LOCK_POLL_MS = 2_000;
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
  // Separates deployments that share one Redis (e.g. live and local dev): every channel
  // and key becomes krikbuzz:<namespace>:... Empty keeps the plain krikbuzz:... names.
  namespace = '',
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
  const ns = namespace ? `krikbuzz:${namespace}` : 'krikbuzz';
  const names = namespace
    ? { events: `${ns}:events`, rpc: `${ns}:rpc`, viewers: `${ns}:viewers`, lock: `${ns}:sim-lock` }
    : { events: EVENTS_CHANNEL, rpc: RPC_CHANNEL, viewers: VIEWERS_KEY, lock: LOCK_KEY };
  const handlers = new Set();
  const rpcHandlers = new Map(); // method -> async (params) => result
  const pendingCalls = new Map(); // id -> { resolve, reject, timer }
  const replyChannel = `${names.rpc}:reply:${instanceId}`;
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
    await sub.subscribe(names.events, (raw) => {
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
    // Requests are answered only by the simulator lock holder; replies go to the caller's channel.
    await sub.subscribe(names.rpc, (raw) => {
      let req;
      try {
        req = JSON.parse(raw);
      } catch {
        return;
      }
      if (!holder || req.from === instanceId) return;
      handleRpc(req).catch((err) => log.error?.('[redis] rpc failed:', err?.message ?? err));
    });
    await sub.subscribe(replyChannel, (raw) => {
      let res;
      try {
        res = JSON.parse(raw);
      } catch {
        return;
      }
      const p = pendingCalls.get(res.id);
      if (!p) return;
      pendingCalls.delete(res.id);
      timers.clearTimeout(p.timer);
      if (res.ok) p.resolve(res.result);
      else p.reject(Object.assign(new Error(res.error?.message ?? 'Remote call failed'), res.error ?? {}));
    });
    subscribed = true;
  }

  async function handleRpc(req) {
    const fn = rpcHandlers.get(req.method);
    if (!fn) return;
    let reply;
    try {
      reply = { id: req.id, ok: true, result: await fn(req.params) };
    } catch (err) {
      // Carry the API error shape across (code, status, message) so the caller answers the same way.
      reply = { id: req.id, ok: false, error: { code: err?.code, status: err?.status, message: err?.message } };
    }
    await pub.publish(`${names.rpc}:reply:${req.from}`, JSON.stringify(reply));
  }

  /** Register a method the lock holder answers for the other instances. */
  function handle(method, fn) {
    rpcHandlers.set(method, fn);
  }

  /**
   * Run `method` on the simulator lock holder. On the holder itself it runs locally.
   * Rejects with { code: 'UNAVAILABLE', status: 503 } when no holder answers in time.
   */
  async function call(method, params, timeoutMs = RPC_TIMEOUT_MS) {
    if (holder && rpcHandlers.has(method)) return rpcHandlers.get(method)(params);
    if (!isReady(pub) || pubDown || !subscribed) {
      throw Object.assign(new Error('Match service unavailable, try again'), { code: 'UNAVAILABLE', status: 503 });
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = timers.setTimeout(() => {
        pendingCalls.delete(id);
        reject(Object.assign(new Error('Match service did not answer, try again'), { code: 'UNAVAILABLE', status: 503 }));
      }, timeoutMs);
      pendingCalls.set(id, { resolve, reject, timer });
      pub.publish(names.rpc, JSON.stringify({ id, from: instanceId, method, params })).catch((err) => {
        pendingCalls.delete(id);
        timers.clearTimeout(timer);
        reject(Object.assign(err, { code: 'UNAVAILABLE', status: 503 }));
      });
    });
  }

  /** Record this instance's visible-viewer count (expires after VIEWER_TTL_MS without a refresh). */
  async function reportViewers(visible) {
    if (!isReady(pub) || pubDown) return false;
    try {
      await pub.hSet(names.viewers, instanceId, `${visible}:${now()}`);
      await pub.pExpire(names.viewers, VIEWER_TTL_MS * 3);
      return true;
    } catch {
      return false;
    }
  }

  /** Visible viewers on every instance with a fresh report; null when Redis is unavailable. */
  async function totalViewers() {
    if (!isReady(pub) || pubDown) return null;
    try {
      const all = await pub.hGetAll(names.viewers);
      let total = 0;
      for (const v of Object.values(all ?? {})) {
        const [n, at] = String(v).split(':').map(Number);
        if (now() - at <= VIEWER_TTL_MS) total += n || 0;
      }
      return total;
    } catch {
      return null;
    }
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
      await pub.publish(names.events, JSON.stringify({ from: instanceId, kind, matchId, message }));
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
      const ok = await pub.set(names.lock, instanceId, { NX: true, PX: lockTtlMs });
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
    const res = await pub.eval(RENEW_SCRIPT, { keys: [names.lock], arguments: [instanceId, String(lockTtlMs)] });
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
      return Number(await pub.eval(RELEASE_SCRIPT, { keys: [names.lock], arguments: [instanceId] })) === 1;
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
    for (const [id, p] of pendingCalls) {
      timers.clearTimeout(p.timer);
      p.reject(Object.assign(new Error('Shutting down'), { code: 'UNAVAILABLE', status: 503 }));
      pendingCalls.delete(id);
    }
  }

  return {
    instanceId,
    /** Key prefix for other shared state (rate limits), e.g. 'krikbuzz:krikbuzz-dev'. */
    namespace: ns,
    start,
    stop,
    publish,
    onMessage,
    lock: { acquire, renew, release, isHolder: () => holder },
    /** Ready command client for shared state (rate limits), or null while Redis is down. */
    client: () => (isReady(pub) && !pubDown ? pub : null),
    handle,
    call,
    reportViewers,
    totalViewers,
    lockTick,
  };
}
