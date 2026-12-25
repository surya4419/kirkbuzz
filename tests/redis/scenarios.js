// Shared Redis bridge scenarios, run against a real Redis (redis.integration.test.js)
// and against an in-memory fake (redis.fake.test.js). Requirements 18.1-18.6.
//
// A `backend` provides:
//   url, createClient(url), killConnections(), cleanupLock(prefix), retryWaitMs, close()
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach } from 'vitest';
import WebSocket from 'ws';
import { createHub } from '../../server/src/ws/hub.js';
import { createRedisBridge, LOCK_TTL_MS, LOCK_POLL_MS, RETRY_MS } from '../../server/src/ws/redisBridge.js';

// Short lock timings so takeover can be observed in a test (production: 30 s / 10 s / 10 s).
const TTL = 900;
const RENEW = 300;
const POLL = 300;
const SLACK_MS = 800;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, timeoutMs = 5000, stepMs = 20) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error('until: timed out');
    await sleep(stepMs);
  }
}

const rec = (matchId, seq) => ({
  matchId, seq, cycle: 1, innings: 1, over: 0, ball: 1, delivery: seq, legal: true,
  batter: 'f1', nonStriker: 'f2', bowler: 'c7', runs: 1, extras: 0, extraType: null,
  totalRuns: 1, wicket: false, dismissal: null,
  score: { runs: seq, wickets: 0, overs: '0.1', runRate: 6, target: null },
  commentary: 'x', commentarySource: 'library', timestamp: 1700000000000,
});

const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
const silent = { log() {}, warn() {}, error() {} };

export function registerRedisScenarios({ prefix, getBackend }) {
  const closers = [];
  let backend;
  let tag;
  let matchId;

  afterEach(async () => {
    for (const c of closers.splice(0).reverse()) {
      try {
        await c();
      } catch {
        /* ignore */
      }
    }
    await backend?.cleanupLock(tag);
  });

  function begin() {
    backend = getBackend();
    tag = `krikbuzz-test-${randomUUID()}`;
    matchId = `redis-test-${randomUUID()}`;
  }

  /** One server instance: bridge + hub on an ephemeral port, optionally with a persisting fake simulator. */
  async function makeNode(label, { withSim = false, persisted = null, timers, gate = null } = {}) {
    const server = http.createServer();
    const hub = createHub({
      store: { maxSeq: async () => 0, ballsSince: async () => [] },
      isKnownMatch: (id) => id === matchId,
      timers: { setInterval: () => 1, clearInterval: () => {} },
    });
    hub.attach(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    const node = { label, hub, port, ws: [], acquired: 0, lost: 0 };
    let simTimer = null;
    let running = false;
    node.simRunning = () => running;
    node.simStart = () => {
      if (running) return;
      running = true;
      const tick = async () => {
        if (!running) return;
        const seq = persisted.length + 1; // continue from maxSeq + 1
        persisted.push(seq); // persist first ...
        await node.emit(matchId, rec(matchId, seq)); // ... then publish
        if (running) simTimer = setTimeout(tick, 40);
      };
      tick();
    };
    node.simStop = () => {
      running = false;
      clearTimeout(simTimer);
    };

    const bridge = createRedisBridge({
      url: backend.url,
      createClient: backend.createClient,
      instanceId: `${tag}-${label}`,
      log: silent,
      lockTtlMs: TTL,
      renewMs: RENEW,
      pollMs: POLL,
      retryMs: 200,
      ...(timers ? { timers } : {}),
      onAcquired: async () => {
        node.acquired += 1;
        if (gate) await gate; // every bridge is subscribed before the first ball
        if (withSim) node.simStart();
      },
      onLost: () => {
        node.lost += 1;
        node.simStop();
      },
    });
    node.bridge = bridge;
    bridge.onMessage(({ kind, matchId: id, message }) => {
      if (kind === 'ball') hub.broadcast(id, message);
      else hub.broadcastMessage(id, message);
    });
    // Same publish-then-fallback wiring as startRuntime.
    node.emit = (id, record) =>
      bridge
        .publish(id, record, 'ball')
        .then((sent) => {
          if (!sent) hub.broadcast(id, record);
          return sent;
        })
        .catch(() => hub.broadcast(id, record));

    closers.push(async () => {
      node.simStop();
      for (const w of node.ws) w.terminate();
      await bridge.stop();
      hub.close();
      await new Promise((r) => server.close(r));
    });
    return node;
  }

  async function connectClient(node) {
    const before = node.hub.viewerCount();
    const ws = new WebSocket(`ws://127.0.0.1:${node.port}/ws?matchId=${matchId}`);
    const seqs = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'ball') seqs.push(m.seq);
    });
    node.ws.push(ws);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    await until(() => node.hub.viewerCount() > before);
    return { ws, seqs };
  }

  describe('redis bridge', () => {
    it(`${prefix}-1: publish on one instance, each client on two hubs receives each ball exactly once (Req 18.1, 18.2)`, async () => {
      begin();
      const a = await makeNode('a');
      const b = await makeNode('b');
      await a.bridge.start();
      await b.bridge.start();
      const ca = await connectClient(a);
      const cb = await connectClient(b);
      const cb2 = await connectClient(b);

      for (const s of [1, 2, 3, 4, 5]) await a.emit(matchId, rec(matchId, s));
      for (const s of [6, 7, 8]) await b.emit(matchId, rec(matchId, s));

      await until(() => [ca, cb, cb2].every((c) => c.seqs.length >= 8));
      await sleep(250); // any duplicate delivery would show up now
      for (const c of [ca, cb, cb2]) expect(c.seqs).toEqual(range(8));
    }, 20_000);

    it(`${prefix}-2: only one of three bridges holds the simulator lock, and it stays single (Req 18.3)`, async () => {
      begin();
      const nodes = [await makeNode('a'), await makeNode('b'), await makeNode('c')];
      await Promise.all(nodes.map((n) => n.bridge.start()));

      await until(() => nodes.some((n) => n.bridge.lock.isHolder()));
      for (let i = 0; i < 4; i++) {
        await sleep(POLL);
        expect(nodes.filter((n) => n.bridge.lock.isHolder())).toHaveLength(1);
        expect(nodes.reduce((sum, n) => sum + n.acquired, 0)).toBe(1);
      }
      // Holder releases; exactly one standby takes over.
      const holder = nodes.find((n) => n.bridge.lock.isHolder());
      await holder.bridge.stop();
      const rest = nodes.filter((n) => n !== holder);
      await until(() => rest.some((n) => n.bridge.lock.isHolder()), TTL + POLL + SLACK_MS * 2);
      expect(rest.filter((n) => n.bridge.lock.isHolder())).toHaveLength(1);
    }, 30_000);

    it(`${prefix}-3: standby takes over within the expiry window of the last renewal with no skipped or repeated ball (Req 18.3, 18.4)`, async () => {
      // Production timings meet the 45 s limit: 30 s expiry + 10 s poll + 5 s start allowance.
      expect(LOCK_TTL_MS + LOCK_POLL_MS + RETRY_MS).toBeLessThanOrEqual(45_000);

      begin();
      const persisted = [];
      const frozen = new Set();
      const crashable = (label) => ({
        setTimeout: (fn, ms) => setTimeout(() => { if (!frozen.has(label)) fn(); }, ms),
        clearTimeout,
      });
      let open;
      const gate = new Promise((r) => (open = r));
      const a = await makeNode('a', { withSim: true, persisted, timers: crashable('a'), gate });
      const b = await makeNode('b', { withSim: true, persisted, timers: crashable('b'), gate });
      const ca = await connectClient(a);
      const cb = await connectClient(b);
      // Both bridges are started (and subscribed) at once; whichever wins the lock runs the simulator.
      await Promise.all([a.bridge.start(), b.bridge.start()]);
      open();
      await until(() => a.bridge.lock.isHolder() || b.bridge.lock.isHolder());
      const [holder, standby] = a.bridge.lock.isHolder() ? [a, b] : [b, a];

      await until(() => persisted.length >= 5);
      await sleep(RENEW * 2);
      expect(standby.bridge.lock.isHolder()).toBe(false); // standby while the holder renews

      // Crash the holder: no more renewals, no release, simulator stops.
      const crashedAt = Date.now();
      frozen.add(holder.label);
      holder.simStop();
      const countAtCrash = persisted.length;

      await until(() => standby.bridge.lock.isHolder(), TTL + POLL + SLACK_MS * 2);
      const tookOverAfter = Date.now() - crashedAt;
      // The last renewal was at or before the crash, so this bounds the time since the last renewal.
      expect(tookOverAfter).toBeLessThanOrEqual(TTL + POLL + SLACK_MS);
      expect(standby.simRunning()).toBe(true);
      expect(holder.simRunning()).toBe(false);

      await until(() => persisted.length >= countAtCrash + 5);
      standby.simStop();
      await sleep(250);
      const total = persisted.length;
      expect(persisted).toEqual(range(total)); // continued from maxSeq + 1, nothing repeated
      for (const c of [ca, cb]) expect(c.seqs).toEqual(range(total)); // none skipped, none repeated
    }, 30_000);

    it(`${prefix}-4: after a Redis outage local clients keep receiving balls and the bridge reconnects (Req 18.5, 18.6)`, async () => {
      begin();
      const a = await makeNode('a');
      const b = await makeNode('b');
      await a.bridge.start();
      await b.bridge.start();
      const ca = await connectClient(a);
      const cb = await connectClient(b);

      // Round-trip probe: true once publish works AND the subscription delivers it back.
      let probeId = 0;
      const seenBy = { a: new Set(), b: new Set() };
      for (const [k, n] of [['a', a], ['b', b]]) {
        n.bridge.onMessage(({ kind, matchId: id }) => {
          if (kind === 'msg' && id.startsWith('probe-')) seenBy[k].add(id);
        });
      }
      const roundTrip = async () => {
        const id = `probe-${probeId++}`;
        if (!(await a.bridge.publish(id, { type: 'probe' }, 'msg'))) return false;
        await sleep(100);
        return seenBy.a.has(id) && seenBy.b.has(id);
      };

      await a.emit(matchId, rec(matchId, 1));
      await until(() => ca.seqs.length >= 1 && cb.seqs.length >= 1);

      await backend.killConnections();
      // A managed Redis (Redis Cloud) may let the client reconnect within tens of ms, so the
      // outage can be shorter than one probe. The fake keeps Redis down until reconnect.
      const sawDown = await until(async () => !(await a.bridge.publish('probe-down', { type: 'probe' }, 'msg')), 3000, 10).then(
        () => true,
        () => false,
      );
      if (backend.outageAlwaysVisible) expect(sawDown).toBe(true);

      // Local clients of the instance keep receiving balls, exactly once, outage or not.
      await a.emit(matchId, rec(matchId, 2));
      await until(() => ca.seqs.length >= 2);
      expect(ca.seqs).toEqual([1, 2]);

      // The bridge reconnects and resumes publish and subscribe.
      await until(roundTrip, backend.retryWaitMs, 50);
      await a.emit(matchId, rec(matchId, 3));
      await until(() => ca.seqs.length >= 3);
      await sleep(250);
      expect(ca.seqs).toEqual([1, 2, 3]); // exactly once, via Redis again
      // B missed seq 2 if Redis was down when it was sent (recovered by `since` replay in production).
      if (sawDown) expect(cb.seqs).toEqual([1, 3]);
      else expect([[1, 3], [1, 2, 3]]).toContainEqual(cb.seqs);
    }, 40_000);
  });
}
