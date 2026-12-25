// Two deployments sharing one Redis (live `krikbuzz` and local `krikbuzz-dev`) must be
// fully separate: each has its own simulator lock holder, and balls, chat and remote
// calls never cross between them.
import { describe, it, expect, afterEach } from 'vitest';
import { createFakeRedisServer } from './fakeRedis.js';
import { createRedisBridge } from '../../server/src/ws/redisBridge.js';
import { until } from './scenarios.js';

const silent = { log() {}, warn() {}, error() {} };
const open = [];
afterEach(async () => {
  for (const b of open.splice(0)) await b.stop();
});

function bridgeOn(server, namespace, id) {
  const got = [];
  const b = createRedisBridge({
    url: 'redis://fake',
    createClient: async () => server.createClient(),
    namespace,
    instanceId: id,
    log: silent,
    lockTtlMs: 900,
    renewMs: 200,
    pollMs: 200,
  });
  b.onMessage((env) => got.push(env));
  open.push(b);
  return { b, got };
}

describe('Redis namespaces', () => {
  it('each namespace has its own lock holder, and events never cross namespaces', async () => {
    const server = createFakeRedisServer();
    const live1 = bridgeOn(server, 'krikbuzz', 'live-1');
    const live2 = bridgeOn(server, 'krikbuzz', 'live-2');
    const dev1 = bridgeOn(server, 'krikbuzz-dev', 'dev-1');
    for (const x of [live1, live2, dev1]) await x.b.start();
    await until(() => [live1, live2].filter((x) => x.b.lock.isHolder()).length === 1 && dev1.b.lock.isHolder());

    await dev1.b.publish('demo', { type: 'ball', seq: 99 }, 'ball');
    await live1.b.publish('demo', { type: 'chat', text: 'hi' }, 'msg');
    await until(() => live2.got.length === 1 && dev1.got.length === 1);
    expect(live2.got.map((e) => e.message.type)).toEqual(['chat']); // the dev ball never arrives
    expect(dev1.got.map((e) => e.message.type)).toEqual(['ball']); // the live chat never arrives
    expect(server.get('krikbuzz:krikbuzz:sim-lock')).toMatch(/^live-/);
    expect(server.get('krikbuzz:krikbuzz-dev:sim-lock')).toBe('dev-1');
  });

  it('a remote call is answered by the lock holder of its own namespace only', async () => {
    const server = createFakeRedisServer();
    const live1 = bridgeOn(server, 'krikbuzz', 'live-1');
    const live2 = bridgeOn(server, 'krikbuzz', 'live-2');
    const dev1 = bridgeOn(server, 'krikbuzz-dev', 'dev-1');
    for (const x of [live1, live2, dev1]) {
      x.b.handle('whoami', async () => x.b.instanceId);
      await x.b.start();
    }
    await until(() => [live1, live2].some((x) => x.b.lock.isHolder()) && dev1.b.lock.isHolder());
    const holder = live1.b.lock.isHolder() ? live1 : live2;
    const standby = holder === live1 ? live2 : live1;
    expect(await standby.b.call('whoami', {}, 2000)).toBe(holder.b.instanceId);
    expect(await holder.b.call('whoami', {}, 2000)).toBe(holder.b.instanceId); // runs locally
  });

  it('a remote call with no holder answering fails with 503 UNAVAILABLE', async () => {
    const server = createFakeRedisServer();
    const a = bridgeOn(server, 'solo', 'a');
    a.b.handle('whoami', async () => 'a');
    await a.b.start();
    await until(() => a.b.lock.isHolder());
    await a.b.lock.release(); // nobody holds the lock now
    await expect(a.b.call('whoami', {}, 300)).rejects.toMatchObject({ code: 'UNAVAILABLE', status: 503 });
  });
});
