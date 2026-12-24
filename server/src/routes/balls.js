import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import { buildBallMessage } from '../ws/messages.js';

export const MAX_SINCE = 2147483647;

// since is optional (default 0); when present it must be a plain decimal integer in range.
export const sinceQuerySchema = z.object({
  since: z
    .string()
    .regex(/^\d+$/, 'since must be an integer from 0 to 2147483647')
    .transform(Number)
    .refine((n) => n <= MAX_SINCE, 'since must be an integer from 0 to 2147483647')
    .optional(),
});

/**
 * GET /matches/:id/balls?since=N
 * @param {object} deps
 * @param {{findById: (id: string) => any}} deps.matches
 * @param {{listSince: (matchId: string, since: number) => any}} deps.balls store of balls
 */
export function ballsRouter({ matches, balls }) {
  const router = Router();

  router.get('/matches/:id/balls', validate(sinceQuerySchema, 'query'), async (req, res, next) => {
    try {
      const since = req.valid.query.since ?? 0;
      const match = await matches.findById(req.params.id);
      if (!match) throw new AppError('NOT_FOUND', 404, 'Match not found');
      const list = await balls.listSince(String(match.id ?? match._id ?? req.params.id), since);
      const sorted = [...list].filter((b) => b.seq > since).sort((a, b) => a.seq - b.seq);
      // Same objects as the WebSocket `ball` messages (spec section 8).
      res.status(200).json({ balls: sorted.map(buildBallMessage) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
