/**
 * Process entry (npm start). Runs WORKERS copies of the server on one port with
 * Node's built-in cluster module (G1: two hub instances behind one link).
 *
 * - Every worker is a full instance: Express, WebSocket hub, ring buffer.
 * - Workers share no memory. Balls and chat reach every worker through Redis
 *   pub/sub, and the Redis simulator lock lets exactly one worker bowl.
 * - New connections are spread across workers; a WebSocket stays on the worker
 *   that accepted it, so no sticky sessions are needed.
 * - A worker that dies is restarted; meanwhile another worker takes the lock.
 *
 * Without REDIS_URL, or with WORKERS=1, this runs one instance in this process,
 * exactly like `node server/src/index.js`. More than one worker without Redis is
 * refused, because each would run its own simulator.
 */
import cluster from 'node:cluster';

const requested = Math.max(1, Number.parseInt(process.env.WORKERS ?? '1', 10) || 1);
const hasRedis = Boolean(process.env.REDIS_URL && process.env.REDIS_URL.trim());
const workers = hasRedis ? requested : 1;

if (cluster.isPrimary && workers > 1) {
  console.log(`[cluster] starting ${workers} workers (Redis pub/sub and simulator lock)`);
  let stopping = false;
  const recent = []; // restart times, to back off a crash loop
  let nextIndex = 0;
  const fork = () => cluster.fork({ WORKER_INDEX: String(nextIndex++) });
  for (let i = 0; i < workers; i++) fork();
  cluster.on('exit', (worker, code, signal) => {
    if (stopping) return;
    const now = Date.now();
    recent.push(now);
    while (recent.length && now - recent[0] > 60_000) recent.shift();
    const delay = recent.length > 5 ? 10_000 : 1_000;
    console.warn(`[cluster] worker ${worker.process.pid} exited (${signal ?? code}); restarting in ${delay / 1000}s`);
    setTimeout(fork, delay);
  });
  const shutdown = (sig) => {
    stopping = true;
    console.log(`[cluster] ${sig}: stopping workers`);
    for (const w of Object.values(cluster.workers ?? {})) w?.kill('SIGTERM');
    setTimeout(() => process.exit(0), 10_000).unref();
    cluster.on('exit', () => {
      if (Object.keys(cluster.workers ?? {}).length === 0) process.exit(0);
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
} else {
  if (requested > 1 && !hasRedis) {
    console.warn(`[cluster] WORKERS=${requested} needs REDIS_URL; running one instance`);
  }
  const { main, startRuntime } = await import('./index.js');
  main({ prepare: (ctx) => startRuntime({ ...ctx, log: console }) });
}
