import http from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { validateConfig } from './config.js';
import { createApp } from './app.js';
import { connectDb } from './models/connect.js';
import { ensureIndexes } from './models/indexes.js';
import { seedIfEmpty, seedCommentary } from './models/seed.js';
import { playerNameMap } from './sim/roster.js';
import { foldInnings, resultText, toInnings } from './sim/scorecard.js';
import { windowOf } from './services/predictions.js';
import { AppError } from './lib/errors.js';
import { createSlidingLimiter } from './lib/limiter.js';
import { createRedisLimiter } from './lib/redisLimiter.js';
import { CHAT_LIMIT, CHAT_WINDOW_MS } from './services/chat.js';
import { ASK_LIMIT, ASK_WINDOW_MS } from './services/ask.js';
import { LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_MS } from './routes/auth.js';
import { selectLine, loadLibrary } from './ai/commentary.js';
import { systemRng } from './lib/rng.js';
import { Chat, Match, Player, Prediction, User } from './models/index.js';
import { createBallStore } from './models/Ball.js';
import { cached } from './lib/ttlCache.js';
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
import { createGroqClient } from './ai/groqClient.js';
import { createDetailCommentary } from './ai/detailCommentary.js';
import { createMongoUsageStore } from './ai/budget.js';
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
  // Hot reads cached briefly: every authenticated request loads its user, and most routes
  // check the match exists. A role change is picked up within 30 s.
  const userById = cached(async (id) => {
    try {
      return withId(await UserModel.findById(String(id)).lean());
    } catch {
      return null; // malformed id
    }
  });
  const matchById = cached(async (id) => withId(await MatchModel.findById(String(id)).lean()), { ttlMs: 60_000 });
  return {
    users: {
      findByEmail: async (email) =>
        withId(await UserModel.findOne({ email: String(email).toLowerCase() }).lean()),
      findById: (id) => userById(id),
      create: async (doc) => withId((await UserModel.create(doc)).toObject()),
    },
    predictions: {
      create: async (doc) => (await PredictionModel.create(doc)).toObject(),
      findOne: async (filter) => PredictionModel.findOne(filter).lean(),
      find: async (filter) => PredictionModel.find(filter).lean(),
      /** Returns the number of documents changed (0 on a re-run: callers filter on points: null). */
      updateMany: async (filter, set) => {
        const r = await PredictionModel.updateMany(filter, { $set: set });
        return r.modifiedCount ?? r.nModified ?? 0;
      },
      recentFor: async (userId, matchId, limit) =>
        PredictionModel.find({ userId: String(userId), matchId: String(matchId) }).sort({ createdAt: -1 }).limit(limit).lean(),
    },
    chats: {
      create: async (doc) => withId((await ChatModel.create(doc)).toObject()),
      recent: async (matchId, limit) =>
        (await ChatModel.find({ matchId: String(matchId) }).sort({ createdAt: -1, _id: -1 }).limit(limit).lean()).map(withId).reverse(),
    },
    matches: {
      list: async () => (await MatchModel.find({}).sort({ createdAt: 1 }).lean()).map(withId),
      findById: (id) => matchById(id),
    },
    players: {
      listForMatch: async (match) =>
        PlayerModel.find({ matchId: String(match.id ?? match._id) }).sort({ order: 1 }).lean(),
    },
    // GET /balls returns every ball after since, up to BALLS_PAGE per request (about 2 MB).
    balls: { listSince: (matchId, since) => store.ballsSince(matchId, since, BALLS_PAGE) },
    leaderboard: {
      /** Sum of scored prediction points per user; cycle null = all cycles. */
      totals: async (matchId, cycle, limit) =>
        PredictionModel.aggregate([
          { $match: { matchId: String(matchId), points: { $ne: null }, ...(cycle == null ? {} : { cycle }) } },
          { $group: { _id: '$userId', points: { $sum: '$points' } } },
          { $addFields: { uid: { $convert: { input: '$_id', to: 'objectId', onError: null, onNull: null } } } },
          { $lookup: { from: 'users', localField: 'uid', foreignField: '_id', as: 'user' } },
          { $unwind: '$user' },
          { $project: { _id: 0, userId: { $toString: '$_id' }, points: 1, name: '$user.name', createdAt: '$user.createdAt' } },
          { $sort: { points: -1, createdAt: 1, userId: 1 } },
          { $limit: limit },
        ]),
    },
    /** Keep the match document's live fields current (fire and forget). */
    recordProgress: (matchId, { seq, cycle }) =>
      MatchModel.updateOne({ _id: String(matchId) }, { $max: { lastSeq: seq }, $set: { currentCycle: cycle } }),
    isKnownMatch: async (id) => Boolean(await matchById(id)),
    listMatchIds: async () => (await MatchModel.find({}, { _id: 1 }).lean()).map((m) => String(m._id)),
    store,
  };
}

export const BALLS_PAGE = 5000;

/** Player id (f1..f11, c1..c11) to display name for the demo squads. */
export const defaultPlayerNames = playerNameMap;

/**
 * Synchronous commentary hook for the simulator: no I/O, so it never delays the
 * broadcast. Library line first, then a slot template.
 */
export function createCommentaryFor({ library = loadLibrary(), names = defaultPlayerNames(), rng = systemRng } = {}) {
  return (ball, seq) => selectLine({ ball: { ...ball, seq }, library, templates: names, rng });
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
    // Namespace = the MongoDB database name, so live (krikbuzz) and local dev (krikbuzz-dev)
    // sharing one Redis never see each other's balls, chat, lock or limits.
    let namespace = 'default';
    try {
      namespace = new URL(config.MONGODB_URI).pathname.replace(/^\//, '') || 'default';
    } catch {
      /* keep default */
    }
    bridge = createRedisBridge({ url: env.REDIS_URL.trim(), namespace, log, ...bridgeCallbacks });
    log.log?.(`[redis] namespace krikbuzz:${namespace}`);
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
    if (kind !== 'ball') {
      // Innings summaries are made on the simulator instance; every instance keeps the latest for GET /summary.
      if (message?.type === 'summary') summaryService?.remember?.(message);
      return hub.broadcastMessage(matchId, message);
    }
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

  /** Current cycle from the newest ball this instance holds (works on standby instances too). */
  const cycleOf = (id) => rings.get(String(id))?.latest?.()?.cycle ?? simulator?.peek(id)?.cycle ?? null;

  // With Redis, rate limits are shared by every instance (falling back to memory if Redis is down).
  const limiterFor = (prefix, limit, windowMs) => {
    const local = createSlidingLimiter({ limit, windowMs });
    if (!bridge) return local;
    return createRedisLimiter({
      getClient: () => bridge.client(),
      namespace: bridge.namespace,
      prefix,
      limit,
      windowMs,
      fallback: local,
      onError: (err) => log.warn?.(`[redis] ${prefix} limiter fell back to memory:`, err?.message ?? err),
    });
  };

  // "Someone is watching" across all instances: each reports its visible viewers to Redis.
  let othersWatching = false;
  let viewerTimer = null;
  if (bridge) {
    const refresh = async () => {
      await bridge.reportViewers(hub.presence.someoneWatching() ? 1 : 0);
      const total = await bridge.totalViewers();
      if (total !== null) othersWatching = total > 0;
    };
    viewerTimer = setInterval(() => refresh().catch(() => {}), 5000);
    viewerTimer.unref?.();
  }
  const watchers = { someoneWatching: () => hub.presence.someoneWatching() || othersWatching };

  // Predictions and admin actions must run where the simulator runs (the over lock is decided
  // there). With Redis, a standby instance forwards them to the lock holder.
  const toAppError = (err) =>
    err instanceof AppError ? err : new AppError(err?.code ?? 'INTERNAL', Number(err?.status) || 500, err?.message ?? 'Remote call failed');
  const viaHolder = (method, local) => (params) => (bridge ? bridge.call(method, params).catch((e) => Promise.reject(toAppError(e))) : local(params));

  // One Match_Queue shared by the simulator and the Prediction_Service so that
  // locking, settlement and submissions are serialised with every delivery.
  const queue = createMatchQueue();
  const leaderboardService = adapters.leaderboard
    ? createLeaderboardService({
        source: { ...adapters.leaderboard, isKnownMatch, currentCycle: (id) => cycleOf(id) },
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
  // Detailed commentary: Groq, in batches, only while watched. Its own daily counter
  // (aiUsage ids "groq:YYYY-MM-DD") so it never eats Gemini's ask/moderation quota.
  const usage = adapters.usageStore ?? createMongoUsageStore();
  const groq =
    adapters.groq ??
    createGroqClient({
      getConfig: () => config,
      log: (line) => (log.warn ?? log.log)?.call(log, line),
      budget: createBudget({
        cap: Number(config.GROQ_DAILY_CAP ?? 900),
        store: { get: (d) => usage.get(`groq:${d}`), inc: (d) => usage.inc(`groq:${d}`) },
        onError: (err) => log.error?.('[ai-budget]', err?.message ?? err),
      }),
    });
  groq.announce?.();
  const detail = createDetailCommentary({
    groq,
    presence: watchers,
    batchSize: Number(config.DETAIL_BATCH ?? 20),
    saveDetail: (matchId, seq, text) => store.setDetail?.(matchId, seq, text),
    broadcastMessage: emitMessage,
    onError: (err) => log.error('[detail]', err?.message ?? err),
  });
  // Innings summaries (Req 14): fired from the afterBall hook, never awaited by a delivery.
  const summaryService = createSummaryService({
    store,
    gemini,
    presence: watchers,
    names: playerNames,
    broadcastMessage: emitMessage,
    onError: (err) => log.error('[summary]', err?.message ?? err),
  });
  // Web Push for wickets (Req 17.5-17.8): disabled cleanly without VAPID keys.
  const pushService = adapters.push ?? createPushService({ config, log });
  // The match document's lastSeq / currentCycle follow the stream; never awaited by a delivery.
  const progressHooks = adapters.recordProgress
    ? {
        afterBall: ({ matchId, record }) => {
          Promise.resolve(adapters.recordProgress(matchId, record)).catch((err) => log.error('[match]', err?.message ?? err));
        },
      }
    : null;
  // Every ball gets its instant one-line commentary from the library (or a template).
  const commentary = commentaryFor ?? createCommentaryFor({ names: playerNames });

  simulator = createSim({
    store,
    rng: systemRng,
    queue,
    hooks: composeHooks(predictionService?.hooks, summaryService.hooks, pushService.hooks, progressHooks, detail.hooks),
    broadcast: bridge ? emitBall : hub.broadcast, // without Redis: in-process, exactly as before
    rings: ringFor,
    ballIntervalMs: config.BALL_INTERVAL_MS,
    isKnownMatch,
    commentaryFor: commentary,
    onError: (err) => log.error('[simulator]', err?.message ?? err),
  });

  // Live view for GET /matches/:id. The scorecard is rebuilt from the current cycle's
  // stored balls; lastSeq / cycleStartSeq let a fresh page load fetch only this cycle
  // and then connect with since=lastSeq instead of replaying the whole history.
  const names = playerNameMap();
  async function cycleBalls(id, cycle, cycleStartSeq) {
    const fromRing = rings.get(id)?.since?.(cycleStartSeq - 1);
    const list = fromRing ?? (await store.ballsSince(id, cycleStartSeq - 1, BALLS_PAGE));
    return list.filter((b) => b.cycle === cycle);
  }
  // Everything here is derived from the balls every instance holds (its ring, fed by the
  // stream or by Redis), so a standby instance answers exactly like the simulator one.
  async function snapshot(id) {
    const newest = rings.get(id)?.latest?.() ?? null;
    const lastSeq = newest?.seq ?? (await store.maxSeq(id));
    const cycle = cycleOf(id);
    const first = cycle == null ? null : await store.firstSeqOfCycle(id, cycle);
    const cycleStartSeq = first ?? lastSeq + 1;
    const folded = first == null ? [] : foldInnings(await cycleBalls(id, cycle, cycleStartSeq));
    const innings = folded.map((inn) => toInnings(inn, names));
    const w = folded.length ? windowOf(folded[folded.length - 1].state, cycle) : { innings: 1, over: 1 };
    const predictionWindow = w ? { innings: w.innings, over: w.over, open: true } : null;
    return { lastSeq, cycle, cycleStartSeq, innings, predictionWindow, result: resultText(innings) };
  }
  api.use(matchesRouter({ matches, snapshot, summary: summaryService }));
  // GET /balls: from the in-memory ring when it covers `since` (no database read), else the store.
  const ballsFromRing = {
    listSince: async (id, since) => rings.get(String(id))?.since?.(since) ?? balls.listSince(id, since),
  };
  api.use(ballsRouter({ matches, balls: ballsFromRing }));
  if (adapters.users) {
    api.use(
      authRouter({
        users: adapters.users,
        secret: () => config.JWT_SECRET,
        limiter: limiterFor('login', LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_MS),
      }),
    );
  }

  // Routes that must run on the simulator instance (see viaHolder).
  const simulatorApi = {
    simulate: (matchId, action) => viaHolder('simulate', (p) => simulator.simulate(p.matchId, p.action))({ matchId, action }),
  };
  const predictionApi = predictionService && {
    submit: viaHolder('predictions.submit', (p) => predictionService.submit(p)),
    mine: viaHolder('predictions.mine', (p) => predictionService.mine(p)),
  };
  bridge?.handle('simulate', (p) => simulator.simulate(p.matchId, p.action));
  if (predictionService) {
    bridge?.handle('predictions.submit', (p) => predictionService.submit(p));
    bridge?.handle('predictions.mine', (p) => predictionService.mine(p));
  }

  if (adapters.users) {
    api.use(simulateRouter({ simulator: simulatorApi, users: adapters.users, secret: () => config.JWT_SECRET }));
  }

  if (predictionService) {
    api.use(
      predictionsRouter({
        predictions: predictionApi,
        users: adapters.users,
        secret: () => config.JWT_SECRET,
        isKnownMatch,
      }),
    );
  }

  if (adapters.users) api.use(pushRouter({ push: pushService, users: adapters.users, secret: () => config.JWT_SECRET }));

  if (leaderboardService) api.use(leaderboardRouter({ leaderboard: leaderboardService }));

  if (adapters.chats && adapters.users) {
    // Chat moderation model: Groq (about 0.3-0.5 s) when a key is set, else Gemini. Its own
    // model and daily counter, so it never competes with commentary or Ask for quota.
    const groqMod =
      adapters.groqModeration ??
      createGroqClient({
        getConfig: () => config,
        model: config.GROQ_MODERATION_MODEL || 'openai/gpt-oss-20b',
        options: { temperature: 0, maxTokens: 300, jsonMode: false, reasoningEffort: 'low' },
        label: 'groq-moderation',
        log: (line) => (log.warn ?? log.log)?.call(log, line),
        budget: createBudget({
          cap: Number(config.MODERATION_DAILY_CAP ?? 1000),
          store: { get: (d) => usage.get(`groq-mod:${d}`), inc: (d) => usage.inc(`groq-mod:${d}`) },
          onError: (err) => log.error?.('[ai-budget]', err?.message ?? err),
        }),
      });
    const moderator = groqMod.enabled()
      ? {
          generate: ({ prompt, timeoutMs }) =>
            groqMod.generate({ system: 'You are a strict but fair chat moderator for a cricket fan site.', prompt, timeoutMs }),
        }
      : gemini;
    const chat = createChatService({
      chats: adapters.chats,
      users: adapters.users,
      gemini: moderator,
      broadcastMessage: emitMessage,
      limiter: limiterFor('chat', CHAT_LIMIT, CHAT_WINDOW_MS),
    });
    api.use(chatRouter({ chat, users: adapters.users, secret: () => config.JWT_SECRET, isKnownMatch }));
  }

  if (adapters.users && players) {
    const ask = createAskService({
      source: adapters.askSource ?? defaultBallSource,
      players,
      gemini,
      lastSeq: (id) => rings.get(String(id))?.latestSeq?.() ?? null,
      limiter: limiterFor('ask', ASK_LIMIT, ASK_WINDOW_MS),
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
      if (viewerTimer) clearInterval(viewerTimer);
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
