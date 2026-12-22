import http from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { validateConfig } from './config.js';
import { createApp } from './app.js';
import { connectDb } from './models/connect.js';
import { ensureIndexes } from './models/indexes.js';
import { seedIfEmpty } from './models/seed.js';
import { Match, Player, User } from './models/index.js';
import { createBallStore } from './models/Ball.js';
import { createHub } from './ws/hub.js';
import { createRingBuffer, fillRingBuffer } from './ws/ringBuffer.js';
import { matchesRouter } from './routes/matches.js';
import { ballsRouter } from './routes/balls.js';
import { authRouter } from './routes/auth.js';
import { simulateRouter } from './routes/simulate.js';
import { createSimulator } from './sim/simulator.js';

/** Mongoose documents use `_id`; the routes expect `id` as well. */
const withId = (doc) => (doc ? { ...doc, id: String(doc._id) } : null);

/**
 * Adapt the real Mongoose models to the dependency interfaces the routes expect.
 * Models and the store are injectable for tests.
 */
export function createDataAdapters({
  MatchModel = Match,
  PlayerModel = Player,
  UserModel = User,
  store = createBallStore(),
} = {}) {
  return {
    users: {
      findByEmail: async (email) =>
        withId(await UserModel.findOne({ email: String(email).toLowerCase() }).lean()),
      findById: async (id) => {
        try {
          return withId(await UserModel.findById(String(id)).lean());
        } catch {
          return null; // malformed id
        }
      },
      create: async (doc) => withId((await UserModel.create(doc)).toObject()),
    },
    matches: {
      list: async () => (await MatchModel.find({}).sort({ createdAt: 1 }).lean()).map(withId),
      findById: async (id) => withId(await MatchModel.findById(String(id)).lean()),
    },
    players: {
      listForMatch: async (match) =>
        PlayerModel.find({ matchId: String(match.id ?? match._id) }).sort({ order: 1 }).lean(),
    },
    balls: { listSince: (matchId, since) => store.ballsSince(matchId, since) },
    isKnownMatch: async (id) => Boolean(await MatchModel.exists({ _id: String(id) })),
    listMatchIds: async () => (await MatchModel.find({}, { _id: 1 }).lean()).map((m) => String(m._id)),
    store,
  };
}

/**
 * Real startup sequence, run before the server listens: connect, create
 * indexes, seed, fill ring buffers, attach the hub, mount routers and start
 * the Simulator. Any rejection aborts startup (the caller exits non-zero).
 * Returns { stop() } for graceful shutdown.
 */
export async function startRuntime({
  config,
  env = process.env,
  server,
  api,
  log = console,
  connect = connectDb,
  indexes = ensureIndexes,
  seed = seedIfEmpty,
  disconnect = () => mongoose.disconnect(),
  adapters = createDataAdapters(),
  createSim = createSimulator,
  createWsHub = createHub,
} = {}) {
  await connect(config.MONGODB_URI);
  await indexes();
  await seed({ env });

  const { matches, players, balls, isKnownMatch, listMatchIds, store } = adapters;

  const rings = new Map();
  const ringFor = (id) => {
    if (!rings.has(id)) rings.set(id, createRingBuffer());
    return rings.get(id);
  };
  for (const id of await listMatchIds()) await fillRingBuffer(ringFor(id), store, id);

  const hub = createWsHub({
    getRing: (id) => rings.get(id),
    store,
    isKnownMatch,
    onError: (err) => log.error('[ws]', err?.message ?? err),
  });
  hub.attach(server);

  const simulator = createSim({
    store,
    broadcast: hub.broadcast,
    rings: ringFor,
    ballIntervalMs: config.BALL_INTERVAL_MS,
    isKnownMatch,
    onError: (err) => log.error('[simulator]', err?.message ?? err),
  });

  const peekable = { peek: (id) => simulator.peek(id)?.state ?? null };
  api.use(matchesRouter({ matches, players, simulator: peekable }));
  api.use(ballsRouter({ matches, balls }));
  if (adapters.users) api.use(authRouter({ users: adapters.users, secret: () => config.JWT_SECRET }));

  if (adapters.users) {
    api.use(simulateRouter({ simulator, users: adapters.users, secret: () => config.JWT_SECRET }));
  }

  simulator.start(); // first tick is scheduled within BALL_INTERVAL_MS (<= 3 s)

  return {
    simulator,
    hub,
    async stop() {
      simulator.stop();
      hub.close();
      await disconnect();
    },
  };
}

/**
 * Bootstrap. On invalid config: log every missing/invalid name, do not listen,
 * and exit with code 1 immediately (well within 5 seconds).
 *
 * When `prepare({ config, server, api })` is supplied, the server listens only
 * after it resolves; if it rejects the failure is logged, exit(1) is called and
 * the server never accepts requests. Without `prepare` it listens at once.
 * Dependencies are injectable for tests.
 */
export function main({
  env = process.env,
  log = console,
  exit = (code) => process.exit(code),
  createServer = (app) => http.createServer(app),
  prepare,
  onSignal = (signal, handler) => process.once(signal, handler),
} = {}) {
  const result = validateConfig(env);
  if (!result.ok) {
    for (const name of result.missing) log.error(`Missing required environment variable: ${name}`);
    for (const name of result.invalid) log.error(`Invalid environment variable: ${name}`);
    exit(1);
    return null;
  }

  for (const w of result.warnings ?? []) log.warn(`Warning: ${w}`);

  const { config } = result;
  const api = express.Router(); // mounted before the 404 handler; filled by prepare
  const server = createServer(createApp({ apiRouters: [api] }));

  const listen = () =>
    server.listen(config.PORT, () => {
      log.log(`Krikbuzz listening on port ${config.PORT}`);
    });

  if (!prepare) {
    listen();
    return server;
  }

  let runtime = null;
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.log(`Received ${signal}, shutting down`);
    try {
      await runtime?.stop();
      if (typeof server.close === 'function') {
        await new Promise((resolve) => server.close(() => resolve()));
      }
      exit(0);
    } catch (err) {
      log.error('Shutdown failed:', err?.message ?? err);
      exit(1);
    }
  };

  Promise.resolve()
    .then(() => prepare({ config, env, server, api }))
    .then((rt) => {
      if (shuttingDown) return;
      runtime = rt ?? null;
      listen();
    })
    .catch((err) => {
      log.error(`Startup aborted: ${err?.message ?? err}`);
      Promise.resolve(runtime?.stop?.())
        .catch(() => {})
        .finally(() => exit(1));
    });

  for (const sig of ['SIGINT', 'SIGTERM']) onSignal(sig, () => shutdown(sig));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main({ prepare: (ctx) => startRuntime({ ...ctx, log: console }) });
}
