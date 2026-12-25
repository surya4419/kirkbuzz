/**
 * Sliding-window limiter shared by every instance through Redis (G1), with the same
 * interface as lib/limiter.js but async: check / peek / record resolve
 * { allowed, retryAfterSec }.
 *
 * Each key is a sorted set of hit timestamps. One Lua script per call prunes old
 * hits, counts, and (for check/record) adds the new hit, atomically, using the Redis
 * server clock so instances on different machines agree on "now".
 * If Redis is unavailable the in-memory `fallback` limiter decides, so chat and ask
 * keep working (limits are then per instance until Redis is back).
 */
import { randomUUID } from 'node:crypto';

// ARGV: windowMs, limit, mode ('check' | 'peek' | 'record'), member
const SCRIPT = `
local key = KEYS[1]
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local win = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local mode = ARGV[3]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - win)
if mode ~= 'record' then
  local n = redis.call('ZCARD', key)
  if n >= limit then
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    return {0, tonumber(oldest[2]) + win - now}
  end
end
if mode ~= 'peek' then
  redis.call('ZADD', key, now, ARGV[4])
  redis.call('PEXPIRE', key, win)
end
return {1, 0}
`;

/**
 * @param {object} o
 * @param {() => object|null} o.getClient  ready node-redis client, or null when Redis is down
 * @param {string} o.prefix  key namespace, e.g. 'chat'
 * @param {number} o.limit
 * @param {number} o.windowMs
 * @param {{ check, peek, record }} o.fallback  in-memory limiter used when Redis fails
 */
export function createRedisLimiter({ getClient, namespace = 'krikbuzz', prefix, limit, windowMs, fallback, onError = () => {} }) {
  async function run(mode, key) {
    const client = getClient?.();
    if (!client) return null;
    try {
      const [ok, waitMs] = await client.eval(SCRIPT, {
        keys: [`${namespace}:rl:${prefix}:${key}`],
        arguments: [String(windowMs), String(limit), mode, `${Date.now()}-${randomUUID()}`],
      });
      return Number(ok) === 1
        ? { allowed: true, retryAfterSec: 0 }
        : { allowed: false, retryAfterSec: Math.max(1, Math.ceil(Number(waitMs) / 1000)) };
    } catch (err) {
      onError(err);
      return null;
    }
  }
  return {
    async check(key) {
      return (await run('check', key)) ?? fallback.check(key);
    },
    async peek(key) {
      return (await run('peek', key)) ?? fallback.peek(key);
    },
    async record(key) {
      if (!(await run('record', key))) fallback.record(key);
    },
    shared: true,
  };
}
