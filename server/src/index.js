import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { validateConfig } from './config.js';
import { createApp } from './app.js';

/**
 * Bootstrap. On invalid config: log every missing/invalid name, do not listen,
 * and exit with code 1 immediately (well within 5 seconds).
 * Dependencies are injectable for tests.
 */
export function main({
  env = process.env,
  log = console,
  exit = (code) => process.exit(code),
  createServer = (app) => http.createServer(app),
} = {}) {
  const result = validateConfig(env);
  if (!result.ok) {
    for (const name of result.missing) log.error(`Missing required environment variable: ${name}`);
    for (const name of result.invalid) log.error(`Invalid environment variable: ${name}`);
    exit(1);
    return null;
  }

  for (const w of result.warnings ?? []) log.warn(`Warning: ${w}`);

  const server = createServer(createApp());
  server.listen(result.config.PORT, () => {
    log.log(`Krikbuzz listening on port ${result.config.PORT}`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
