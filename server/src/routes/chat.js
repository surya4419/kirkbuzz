import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { requireRole } from '../middleware/requireRole.js';
import { AppError } from '../lib/errors.js';

export const chatBodySchema = z.object({
  text: z.string().trim().min(1).max(200),
});

/**
 * POST /matches/:id/chat (fan) and GET /matches/:id/chat (public).
 * @param {object} deps
 * @param {{ post: Function, list: Function }} deps.chat Chat_Service
 * @param {{ findById: Function }} deps.users
 * @param {string | (() => string)} deps.secret
 * @param {(id: string) => Promise<boolean>|boolean} [deps.isKnownMatch]
 */
export function chatRouter({ chat, users, secret, isKnownMatch = () => true }) {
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
    '/matches/:id/chat',
    requireAuth,
    requireRole('fan', 'admin'),
    validate(chatBodySchema),
    known,
    async (req, res, next) => {
      try {
        const message = await chat.post({
          userId: req.user.id,
          name: req.user.name,
          matchId: req.params.id,
          text: req.valid.body.text,
        });
        res.status(201).json({ message });
      } catch (err) {
        if (err?.code === 'RATE_LIMITED' && err.retryAfterSec) res.set('Retry-After', String(err.retryAfterSec));
        next(err);
      }
    },
  );

  router.get('/matches/:id/chat', known, async (req, res, next) => {
    try {
      res.status(200).json({ messages: await chat.list(req.params.id) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
