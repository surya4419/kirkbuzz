import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { requireRole } from '../middleware/requireRole.js';
import { AppError } from '../lib/errors.js';

export const askBodySchema = z.object({
  question: z.string().trim().min(1).max(300),
});

/**
 * POST /matches/:id/ask (fan). Order: auth (401), length (400), match (404),
 * then the Ask_Service (limiter, cache, matcher, Gemini, query, template).
 * @param {object} deps
 * @param {{ ask: Function }} deps.ask Ask_Service
 * @param {{ findById: Function }} deps.users
 * @param {string | (() => string)} deps.secret
 * @param {(id: string) => Promise<boolean>|boolean} [deps.isKnownMatch]
 */
export function askRouter({ ask, users, secret, isKnownMatch = () => true }) {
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
    '/matches/:id/ask',
    requireAuth,
    requireRole('fan', 'admin'),
    validate(askBodySchema),
    known,
    async (req, res, next) => {
      try {
        const body = await ask.ask({
          userId: req.user.id,
          matchId: req.params.id,
          question: req.valid.body.question,
        });
        res.status(200).json(body);
      } catch (err) {
        if (err?.code === 'RATE_LIMITED' && err.retryAfterSec) res.set('Retry-After', String(err.retryAfterSec));
        next(err);
      }
    },
  );

  return router;
}
