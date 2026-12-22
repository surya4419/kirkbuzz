import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { healthRouter } from './routes/health.js';
import { notFoundApi } from './middleware/notFoundApi.js';
import { errorHandler } from './middleware/errorHandler.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_WEB_DIST = path.resolve(here, '../../web/dist');

/**
 * Express app factory. Dependencies are injected so tests never touch the network.
 * @param {object} [deps]
 * @param {string} [deps.webDist] directory of the Vite build
 * @param {Array<import('express').Router>} [deps.apiRouters] extra routers mounted under /api
 */
export function createApp({ webDist = DEFAULT_WEB_DIST, apiRouters = [], ...deps } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const api = express.Router();
  api.use(healthRouter(deps));
  for (const r of apiRouters) api.use(r);
  api.use(notFoundApi);
  app.use('/api', api);

  app.use(express.static(webDist, { index: false }));
  // Any other GET without a static match is the SPA entry point.
  app.get('*', (req, res, next) => {
    res.sendFile(path.join(webDist, 'index.html'), (err) => {
      if (err) next(err);
    });
  });

  app.use(errorHandler);
  return app;
}
