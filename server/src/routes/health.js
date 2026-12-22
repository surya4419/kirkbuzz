import { Router } from 'express';

/** Liveness only. Performs no I/O and never calls the AI provider. */
export function healthRouter() {
  const router = Router();
  router.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });
  return router;
}
