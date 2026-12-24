import http from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { validateConfig } from './config.js';
import { createApp } from './app.js';
import { connectDb } from './models/connect.js';
import { ensureIndexes } from './models/indexes.js';
import { seedIfEmpty, seedCommentary, FALCON_NAMES, CHARGER_NAMES } from './models/seed.js';
import { selectLine, loadLibrary } from './ai/commentary.js';
import { systemRng } from './lib/rng.js';
import { Chat, Match, Player, Prediction, User } from './models/index.js';
import { createBallStore } from './models/Ball.js';
import { createHub } from './ws/hub.js';
import { createRingBuffer, fillRingBuffer } from './ws/ringBuffer.js';
import { matchesRouter } from './routes/matches.js';
import { ballsRouter } from './routes/balls.js';
import { authRouter } from './routes/auth.js';
import { simulateRouter } from './routes/simulate.js';
import { createSimulator } from './sim/simulator.js';
import { createMatchQueue } from './sim/matchQueue.js';
import { predictionsRouter } from './routes/predictions.js';
import { createPredictionService } from './services/predictions.js';
import { createLeaderboardService } from './services/leaderboard.js';
import { leaderboardRouter } from './routes/leaderboard.js';
import { chatRouter } from './routes/chat.js';
import { createChatService } from './services/chat.js';
import { askRouter } from './routes/ask.js';
import { createAskService } from './services/ask.js';
import { defaultBallSource } from './ai/ask/queries.js';
import { createGeminiClient } from './ai/geminiClient.js';
import { createBudget } from './ai/budget.js';
import { createLookAhead } from './ai/batcher.js';
import { sampleOutcome } from './sim/sampler.js';
import { createSummaryService } from './ai/summary.js';
import { createPushService } from './services/push.js';
import { pushRouter } from './routes/push.js';

/** Run each named hook of every hook set in order; a missing set is skipped. */
function composeHooks(...sets) {
  const out = {};
  for (const name of ['beforeBall', 'afterBall', 'afterReset']) {
    const fns = sets.map((s) => s?.[name]).filter((f) => typeof f === 'function');
    if (fns.length) out[name] = async (ctx) => { for (const f of fns) await f(ctx); };
  }
  return out;
}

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
  PredictionModel = Prediction,
  ChatModel = Chat,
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
      addPoints: async (id, points) => {
        await UserModel.updateOne({ _id: String(id) }, { $inc: { points } });
      },
    },
    predictions: {
      create: async (doc) => (await PredictionModel.create(doc)).toObject(),
      findOne: async (filter) => PredictionModel.findOne(filter).lean(),
      find: async (filter) => PredictionModel.find(filter).lean(),
      markScored: async (id, points) => {
        const r = await PredictionModel.updateOne({ _id: id, scored: false }, { $set: { scored: true, points } });
        return r.modifiedCount ?? r.nModified ?? 0;
      },
    },
    chats: {
      create: async (doc) => withId((await ChatModel.create(doc)).toObject()),
      recent: async (matchId, limit) =>
        (await ChatModel.find({ matchId: String(matchId) }).sort({ createdAt: -1, _id: -1 }).limit(limit).lean()).map(withId).reverse(),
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
    leaderboard: {
      allTime: async (limit) =>
        (
          await UserModel.find({}, { displayName: 1, points: 1, createdAt: 1 })
            .sort({ points: -1, createdAt: 1, _id: 1 })
            .limit(limit)
            .lean()
        ).map((u) => ({ userId: String(u._id), displayName: u.displayName, points: u.points ?? 0, createdAt: u.createdAt })),
      matchTotals: async (matchId, limit) => {
        const rows = await PredictionModel.aggregate([
          { $match: { matchId: String(matchId), points: { $gt: 0 } } },
          { $group: { _id: '$userId', points: { $sum: '$points' } } },
          { $match: { points: { $gt: 0 } } },
          { $addFields: { uid: { $convert: { input: '$_id', to: 'objectId', onError: null, onNull: null } } } },
          { $lookup: { from: 'users', localField: 'uid', foreignField: '_id', as: 'user' } },
          { $unwind: '$user' },
          { $project: { _id: 0, userId: { $toString: '$_id' }, points: 1, displayName: '$user.displayName', createdAt: '$user.createdAt' } },
          { $sort: { points: -1, createdAt: 1, userId: 1 } },
          { $limit: limit },
        ]);
        return rows;
      },
    },
    isKnownMatch: async (id) => Boolean(await MatchModel.exists({ _id: String(id) })),
    listMatchIds: async () => (await MatchModel.find({}, { _id: 1 }).lean()).map((m) => String(m._id)),
    store,
  };
}

/** Player id (f1..f11, c1..c11) to display name for the demo squads. */
export function defaultPlayerNames() {
  const names = new Map();
  FALCON_NAMES.forEach((n, i) => names.set(`f${i + 1}`, n));
  CHARGER_NAMES.forEach((n, i) => names.set(`c${i + 1}`, n));
  return names;
}

/**
 * Synchronous commentary hook for the simulator (Req 12.1, 12.2, 12.9): no I/O,
 * so it never delays the broadcast. `pendingLines` (seq -> validated Gemini line)
 * is filled by the async Gemini path; otherwise library, then template.
 */
export function createCommentaryFor({
  library = loadLibrary(),
  pendingLines = new Map(),
  names = defaultPlayerNames(),
  rng = systemRng,
} = {}) {
  const commentaryFor = (ball, seq) => {
    const r = selectLine({ ball: { ...ball, seq }, library, pendingLines, templates: names, rng });
    pendingLines.delete?.(seq);
    return r;
  };
  commentaryFor.pendingLines = pendingLines;
  return commentaryFor;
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
  seedLibrary = seedCommentary,
  disconnect = () => mongoose.disconnect(),
  adapters = createDataAdapters(),
  createSim = createSimulator,
  commentaryFor = null,
  createWsHub = createHub,
  createBridge = null,
} = {}) {
  await connect(config.MONGODB_URI);
  await indexes();
  await seed({ env });
  try {
    await seedLibrary();
  } catch (err) {
    // The library is also read from library.json at runtime, so this is not fatal.
    log.warn?.('[commentary] seeding skipped:', err?.message ?? err);
  }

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

  // Redis bridge (Req 18): only when REDIS_URL is set; the module is never loaded otherwise.
  // With a bridge, every instance (publisher included) broadcasts from the subscription.
  // If Redis is down the message is delivered to local clients directly.
  let simulator = null;
  let bridge = null;
  const bridgeCallbacks = {
    onAcquired: () => {
      log.log?.('[redis] simulator lock acquired, starting simulator');
      return simulator?.start();
    },
    onLost: () => {
      log.warn?.('[redis] simulator lock lost, stopping simulator');
      simulator?.stop();
    },
  };
  if (createBridge) {
    bridge = createBridge({ ...bridgeCallbacks, log });
  } else if (env.REDIS_URL && env.REDIS_URL.trim()) {
    const { createRedisBridge } = await import('./ws/redisBridge.js');
    bridge = createRedisBridge({ url: env.REDIS_URL.trim(), log, ...bridgeCallbacks });
  }

  const emitBall = (matchId, record) => {
    if (!bridge) return hub.broadcast(matchId, record);
    bridge
      .publish(matchId, record, 'ball')
      .then((sent) => {
        if (!sent) hub.broadcast(matchId, record);
      })
      .catch(() => hub.broadcast(matchId, record));
  };
  const emitMessage = (matchId, message) => {
    if (!bridge) return hub.broadcastMessage(matchId, message);
    bridge
      .publish(matchId, message, 'msg')
      .then((sent) => {
        if (!sent) hub.broadcastMessage(matchId, message);
      })
      .catch(() => hub.broadcastMessage(matchId, message));
  };
  bridge?.onMessage(({ kind, matchId, message }) => {
    if (kind !== 'ball') return hub.broadcastMessage(matchId, message);
    // Keep this instance's ring buffer gapless so it can serve replay.
    const ring = ringFor(matchId);
    const latest = ring.latestSeq();
    if (latest === null || message.seq === latest + 1) ring.push(message);
    else if (message.seq > latest + 1) {
      // Missed events (e.g. Redis outage): rebuild from the store.
      const fresh = createRingBuffer();
      rings.set(matchId, fresh);
      fillRingBuffer(fresh, store, matchId).catch((err) => log.error('[ws]', err?.message ?? err));
    }
    hub.broadcast(matchId, message);
  });

  // One Match_Queue shared by the simulator and the Prediction_Service so that
  // locking, settlement and submissions are serialised with every delivery.
  const queue = createMatchQueue();
  const leaderboardService = adapters.leaderboard
    ? createLeaderboardService({
        source: { ...adapters.leaderboard, isKnownMatch },
        broadcastMessage: emitMessage,
        onError: (err) => log.error('[leaderboard]', err?.message ?? err),
      })
    : null;
  const predictionService =
    adapters.predictions && adapters.users
      ? createPredictionService({
          queue,
          loadEntry: (id) => simulator.loadEntry(id),
          store,
          predictions: adapters.predictions,
          users: adapters.users,
          broadcastMessage: emitMessage,
          onSettled: ({ matchId }) => leaderboardService?.notifyPointsChanged(matchId),
          onError: (err) => log.error('[predictions]', err?.message ?? err),
        })
      : null;

  // One Gemini client (and budget) shared by commentary batches and chat.
  const gemini =
    adapters.gemini ??
    createGeminiClient({
      getConfig: () => config,
      log: (line) => (log.warn ?? log.log)?.call(log, line),
      budget: createBudget({ cap: Number(config.AI_DAILY_CAP ?? 500), onError: (err) => log.error?.('[ai-budget]', err?.message ?? err) }),
    });
  gemini.announce?.();
  const playerNames = defaultPlayerNames();
  const lookAhead = createLookAhead({
    drawOutcome: () => sampleOutcome(systemRng),
    gemini,
    names: playerNames,
    squadNames: [...playerNames.values()],
  });
  // Innings summaries (Req 14): fired from the afterBall hook, never awaited by a delivery.
  const summaryService = createSummaryService({
    store,
    gemini,
    presence: hub.presence,
    names: playerNames,
    broadcastMessage: emitMessage,
    onError: (err) => log.error('[summary]', err?.message ?? err),
  });
  // Web Push for wickets (Req 17.5-17.8): disabled cleanly without VAPID keys.
  const pushService = adapters.push ?? createPushService({ config, log });
  // Validated look-ahead lines are the commentary's pendingLines (Req 12.7, 12.9).
  const commentary = commentaryFor ?? createCommentaryFor({ pendingLines: lookAhead.pendingLines, names: playerNames });

  simulator = createSim({
    store,
    lookAhead,
    presence: hub.presence,
    commentaryBatch: Number(config.COMMENTARY_BATCH ?? 6),
    rng: systemRng,
    queue,
    hooks: composeHooks(predictionService?.hooks, summaryService.hooks, pushService.hooks),
    broadcast: bridge ? emitBall : hub.broadcast, // without Redis: in-process, exactly as before
    rings: ringFor,
    ballIntervalMs: config.BALL_INTERVAL_MS,
    isKnownMatch,
    commentaryFor: commentary,
    onError: (err) => log.error('[simulator]', err?.message ?? err),
  });

  const peekable = { peek: (id) => simulator.peek(id)?.state ?? null };
  // Feed position for a fresh page load: the client fetches the current cycle's
  // balls (seq >= cycleStartSeq) and then connects with since=lastSeq, instead of
  // replaying the whole stored history.
  const feed = {
    async info(id) {
      const latest = rings.get(id)?.latestSeq?.() ?? null;
      const lastSeq = latest ?? (await store.maxSeq(id));
      const cycle = simulator.peek(id)?.cycle ?? null;
      const first = cycle == null ? null : await store.firstSeqOfCycle(id, cycle);
      return { lastSeq, cycle, cycleStartSeq: first ?? lastSeq + 1 };
    },
  };
  api.use(matchesRouter({ matches, players, simulator: peekable, summary: summaryService, isKnownMatch, feed }));
  api.use(ballsRouter({ matches, balls }));
  if (adapters.users) api.use(authRouter({ users: adapters.users, secret: () => config.JWT_SECRET }));

  if (adapters.users) {
    api.use(simulateRouter({ simulator, users: adapters.users, secret: () => config.JWT_SECRET }));
  }

  if (predictionService) {
    api.use(
      predictionsRouter({
        predictions: predictionService,
        users: adapters.users,
        secret: () => config.JWT_SECRET,
        isKnownMatch,
      }),
    );
  }

  if (adapters.users) api.use(pushRouter({ push: pushService, users: adapters.users, secret: () => config.JWT_SECRET }));

  if (leaderboardService) api.use(leaderboardRouter({ leaderboard: leaderboardService }));

  if (adapters.chats && adapters.users) {
    const chat = createChatService({
      chats: adapters.chats,
      users: adapters.users,
      gemini,
      broadcastMessage: emitMessage,
    });
    api.use(chatRouter({ chat, users: adapters.users, secret: () => config.JWT_SECRET, isKnownMatch }));
  }

  if (adapters.users && players) {
    const ask = createAskService({
      source: adapters.askSource ?? defaultBallSource,
      players,
      gemini,
      lastSeq: (id) => rings.get(String(id))?.latestSeq?.() ?? null,
    });
    api.use(askRouter({ ask, users: adapters.users, secret: () => config.JWT_SECRET, isKnownMatch }));
  }

  if (bridge) {
    // Only the lock holder runs the simulator; standbys poll and take over (Req 18.3, 18.4).
    bridge.start().catch((err) => log.error('[redis]', err?.message ?? err));
  } else {
    simulator.start(); // first tick is scheduled within BALL_INTERVAL_MS (<= 3 s)
  }

  return {
    simulator,
    hub,
    bridge,
    async stop() {
      simulator.stop();
      await bridge?.stop();
      leaderboardService?.stop();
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
