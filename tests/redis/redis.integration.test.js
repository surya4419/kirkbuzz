import { describe, beforeAll, afterAll } from 'vitest';
import { RETRY_MS } from '../../server/src/ws/redisBridge.js';
import { registerRedisScenarios } from './scenarios.js';

// Runs only against a real Redis: set REDIS_URL. Skips cleanly otherwise.
// Only the `krikbuzz:sim-lock` key is touched (and deleted only if one of this test's instances holds it);
// clients created here are named so CLIENT KILL hits only them. No FLUSHALL.
const URL = process.env.REDIS_URL;
const LOCK_KEY = 'krikbuzz:sim-lock';

describe.skipIf(!URL)('Redis bridge (real Redis)', () => {
  const clientName = `krikbuzz-itest-${process.pid}-${Date.now()}`;
  let admin;
  let backend;

  beforeAll(async () => {
    const { createClient } = await import('redis');
    admin = createClient({ url: URL });
    admin.on('error', () => {});
    await admin.connect();
    backend = {
      url: URL,
      // Mirrors createNodeRedisClient (fail-fast commands, 5 s reconnect) plus a name so we can find these connections.
      createClient: async (url) =>
        createClient({
          url,
          name: clientName,
          disableOfflineQueue: true,
          socket: { reconnectStrategy: () => RETRY_MS },
        }),
      killConnections: async () => {
        const list = String(await admin.sendCommand(['CLIENT', 'LIST']));
        for (const line of list.split('\n')) {
          if (!line.includes(`name=${clientName}`)) continue;
          const id = /(?:^|\s)id=(\d+)/.exec(line)?.[1];
          if (id) await admin.sendCommand(['CLIENT', 'KILL', 'ID', id]);
        }
      },
      cleanupLock: async (tag) => {
        const v = await admin.get(LOCK_KEY);
        if (typeof v === 'string' && v.startsWith(tag)) await admin.del(LOCK_KEY);
      },
      retryWaitMs: RETRY_MS + 4000,
    };
  });

  afterAll(async () => {
    await admin?.quit();
  });

  registerRedisScenarios({ prefix: 'REDIS', getBackend: () => backend });
});
