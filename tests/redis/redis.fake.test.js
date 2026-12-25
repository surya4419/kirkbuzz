import { describe } from 'vitest';
import { createFakeRedisServer } from './fakeRedis.js';
import { registerRedisScenarios } from './scenarios.js';

// Always runs: same scenarios as the integration file against an in-memory Redis.
describe('Redis bridge (fake Redis)', () => {
  let backend;
  registerRedisScenarios({
    prefix: 'REDIS-FAKE',
    getBackend: () => {
      const server = createFakeRedisServer({ reconnectMs: 400 });
      backend = {
        url: 'redis://fake',
        createClient: async () => server.createClient(),
        killConnections: async () => server.killConnections(),
        cleanupLock: async (tag) => {
          if (String(server.get('krikbuzz:sim-lock')).startsWith(tag)) server.del('krikbuzz:sim-lock');
        },
        retryWaitMs: 3000,
        outageAlwaysVisible: true, // the fake stays down until reconnect, so the outage must be seen
      };
      return backend;
    },
  });
});
