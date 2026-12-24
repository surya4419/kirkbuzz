import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { requireRole } from '../middleware/requireRole.js';
import { AppError } from '../lib/errors.js';
import { BUCKETS } from '../services/scoring.js';

// over is 1-based. Any positive over is well-formed; whether it is the open one is
// decided by the service from engine state (409 LOCKED otherwise, spec P3).
export const predictionBodySchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(1000),
  bucket: z.enum(BUCKETS),
});

/**
 * POST /matches/:id/predictions (fan or admin: admins have fan rights) and GET /matches/:id/predictions/me.
 * @param {object} deps
 * @param {{ submit: Function, mine: Function }} deps.predictions Prediction_Service
 * @param {{ findById: (id: string) => any }} deps.users
 * @param {string | (() => string)} deps.secret
 * @param {(id: string) => Promise<boolean>|boolean} [deps.isKnownMatch]
 */
export function predictionsRouter({ predictions, users, secret, isKnownMatch = () => true }) {
  const router = Router();
  const requireAuth = createRequireAuth({ secret, findUserById: (id) => users.findById(id) });

  const known = async (req, res, next) => {
    try {
      if (!(await isKnownMatch(req.params.id))) throw new AppError('NOT_FOUND', 404, 'Match not found');
      next();
    } catch (err) {
      next(err);
    }
  };

  router.post(
    '/matches/:id/predictions',
    requireAuth,
    requireRole('fan', 'admin'),
    validate(predictionBodySchema),
    known,
    async (req, res, next) => {
      try {
        const { innings, over, bucket } = req.valid.body;
        const prediction = await predictions.submit({
          userId: req.user.id,
          matchId: req.params.id,
          innings,
          over,
          bucket,
        });
        res.status(201).json({ prediction });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/matches/:id/predictions/me', requireAuth, known, async (req, res, next) => {
    try {
      const out = await predictions.mine({ userId: req.user.id, matchId: req.params.id });
      res.status(200).json(out);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
