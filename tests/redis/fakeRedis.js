// In-memory stand-in for the node-redis surface used by ws/redisBridge.js:
// pub/sub, SET NX PX, and the two Lua scripts (compare-and-renew, compare-and-delete).

export function createFakeRedisServer({ reconnectMs = 300 } = {}) {
  const kv = new Map(); // key -> { value, expiresAt }
  const clients = new Set();

  const live = (key) => {
    const e = kv.get(key);
    if (!e) return null;
    if (e.expiresAt <= Date.now()) {
      kv.delete(key);
      return null;
    }
    return e;
  };

  class FakeClient {
    constructor() {
      this.isOpen = false;
      this.isReady = false;
      this.handlers = new Map(); // event -> fn[]
      this.subs = new Map(); // channel -> listener
      this.reconnectTimer = null;
      clients.add(this);
    }

    on(evt, fn) {
      if (!this.handlers.has(evt)) this.handlers.set(evt, []);
      this.handlers.get(evt).push(fn);
      return this;
    }

    emit(evt, ...args) {
      for (const fn of this.handlers.get(evt) ?? []) fn(...args);
    }

    duplicate() {
      return new FakeClient();
    }

    async connect() {
      this.isOpen = true;
      this.isReady = true;
      this.emit('ready');
    }

    ensureReady() {
      if (!this.isReady) throw new Error('The client is closed');
    }

    async publish(channel, message) {
      this.ensureReady();
      let n = 0;
      for (const c of clients) {
        const listener = c.subs.get(channel);
        if (listener && c.isReady) {
          n += 1;
          setImmediate(() => c.isReady && listener(message, channel));
        }
      }
      return n;
    }

    async subscribe(channel, listener) {
      this.ensureReady();
      this.subs.set(channel, listener);
    }

    async set(key, value, { NX = false, PX } = {}) {
      this.ensureReady();
      if (NX && live(key)) return null;
      kv.set(key, { value, expiresAt: PX ? Date.now() + PX : Infinity });
      return 'OK';
    }

    async eval(script, { keys, arguments: args }) {
      this.ensureReady();
      const e = live(keys[0]);
      const match = e && e.value === args[0];
      if (script.includes("'pexpire'")) {
        if (!match) return 0;
        e.expiresAt = Date.now() + Number(args[1]);
        return 1;
      }
      if (script.includes("'del'")) {
        if (!match) return 0;
        kv.delete(keys[0]);
        return 1;
      }
      throw new Error('fake redis: unsupported script');
    }

    async quit() {
      clearTimeout(this.reconnectTimer);
      this.isOpen = false;
      this.isReady = false;
      this.subs.clear();
      clients.delete(this);
    }
  }

  return {
    createClient: () => new FakeClient(),
    /** Drop every connection; clients reconnect on their own after reconnectMs and keep their subscriptions. */
    killConnections() {
      for (const c of clients) {
        if (!c.isOpen) continue;
        c.isReady = false;
        c.emit('error', new Error('ECONNRESET'));
        clearTimeout(c.reconnectTimer);
        c.reconnectTimer = setTimeout(() => {
          if (!c.isOpen) return;
          c.isReady = true;
          c.emit('ready');
        }, reconnectMs);
      }
    },
    get: (key) => live(key)?.value ?? null,
    del: (key) => kv.delete(key),
    reconnectMs,
  };
}
