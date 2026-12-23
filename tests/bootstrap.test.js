import { describe, it, expect, vi } from 'vitest';
import { main, startRuntime } from '../server/src/index.js';

const env = { MONGODB_URI: 'mongodb://x', JWT_SECRET: 's', ADMIN_EMAIL: 'a@b.c', ADMIN_PASSWORD: 'p', PORT: '4567' };
const mkLog = () => ({ error: vi.fn(), warn: vi.fn(), log: vi.fn() });
const tick = () => new Promise((r) => setImmediate(r));

describe('bootstrap wiring (Req 1.1, 3.1, 4.8, 4.10, 7.1)', () => {
  it('B-1: listens only after prepare resolves', async () => {
    let release;
    const listen = vi.fn();
    const prepare = vi.fn(() => new Promise((r) => (release = r)));
    main({ env, log: mkLog(), exit: vi.fn(), createServer: () => ({ listen }), prepare, onSignal: () => {} });
    await tick();
    expect(listen).not.toHaveBeenCalled();
    release({ stop: vi.fn() });
    await tick();
    expect(listen).toHaveBeenCalledWith(4567, expect.any(Function));
  });

  it('B-2: prepare failure logs, exits 1 and never listens', async () => {
    const listen = vi.fn();
    const exit = vi.fn();
    const log = mkLog();
    const prepare = () => Promise.reject(new Error('Index creation failed: boom'));
    main({ env, log, exit, createServer: () => ({ listen }), prepare, onSignal: () => {} });
    await tick();
    await tick();
    expect(listen).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
    expect(log.error.mock.calls.flat().join(' ')).toContain('Index creation failed');
  });

  it('B-3: startRuntime runs connect, indexes, seed in order, wires hub and simulator; index failure rejects before anything starts', async () => {
    const order = [];
    const adapters = {
      matches: {}, players: {}, balls: {},
      isKnownMatch: async () => true,
      listMatchIds: async () => ['demo'],
      store: { lastBalls: async () => [] },
    };
    const hub = { attach: vi.fn(), broadcast: vi.fn(), close: vi.fn() };
    const sim = { start: vi.fn(), stop: vi.fn(), peek: () => null };
    const createSim = vi.fn(() => sim);
    const base = {
      config: { MONGODB_URI: 'x', BALL_INTERVAL_MS: 700 },
      server: {},
      api: { use: vi.fn() },
      log: mkLog(),
      adapters,
      createWsHub: () => hub,
      createSim,
      disconnect: vi.fn(),
      connect: async () => order.push('connect'),
      seed: async () => order.push('seed'),
    };
    const rt = await startRuntime({ ...base, indexes: async () => order.push('indexes') });
    expect(order).toEqual(['connect', 'indexes', 'seed']);
    expect(hub.attach).toHaveBeenCalled();
    expect(createSim.mock.calls[0][0]).toMatchObject({ ballIntervalMs: 700, broadcast: hub.broadcast });
    expect(sim.start).toHaveBeenCalled();
    expect(base.api.use).toHaveBeenCalledTimes(2);
    await rt.stop();
    expect(sim.stop).toHaveBeenCalled();
    expect(base.disconnect).toHaveBeenCalled();

    const failSim = vi.fn();
    await expect(
      startRuntime({ ...base, createSim: failSim, indexes: async () => { throw new Error('Index creation failed'); } }),
    ).rejects.toThrow('Index creation failed');
    expect(failSim).not.toHaveBeenCalled();
  });

  it('B-4: blank/whitespace REDIS_URL is treated as unset (no bridge, simulator starts directly)', async () => {
    const hub = { attach: vi.fn(), broadcast: vi.fn(), close: vi.fn() };
    const sim = { start: vi.fn(), stop: vi.fn(), peek: () => null };
    const log = mkLog();
    const rt = await startRuntime({
      config: { MONGODB_URI: 'x', BALL_INTERVAL_MS: 700 },
      env: { ...env, REDIS_URL: '   ' },
      server: {},
      api: { use: vi.fn() },
      log,
      adapters: {
        matches: {}, players: {}, balls: {},
        isKnownMatch: async () => true,
        listMatchIds: async () => ['demo'],
        store: { lastBalls: async () => [] },
      },
      createWsHub: () => hub,
      createSim: () => sim,
      disconnect: vi.fn(),
      connect: async () => {},
      indexes: async () => {},
      seed: async () => {},
    });
    expect(sim.start).toHaveBeenCalled();
    expect(log.log.mock.calls.flat().join(' ')).not.toContain('[redis]');
    await rt.stop();
  });
});
