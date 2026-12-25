import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { requireRole } from '../middleware/requireRole.js';
import { AppError } from '../lib/errors.js';

export const subscriptionSchema = z.object({
  endpoint: z
    .string()
    .max(2048)
    .url()
    .refine((u) => u.startsWith('https://'), 'endpoint must be https'),
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
});

/**
 * GET /push/public-key (public), POST /push/subscribe and DELETE /push/subscribe
 * (signed-in fans; admins have fan rights).
 */
export function pushRouter({ push, users, secret }) {
  const router = Router();
  const requireAuth = createRequireAuth({ secret, findUserById: (id) => users.findById(id) });
  const enabled = (req, res, next) =>
    push.enabled ? next() : next(new AppError('PUSH_DISABLED', 503, 'Push notifications are not configured'));

  router.get('/push/public-key', enabled, (req, res) => {
    res.status(200).json({ publicKey: push.publicKey });
  });

  router.post(
    '/push/subscribe',
    requireAuth,
    requireRole('fan', 'admin'),
    enabled,
    validate(subscriptionSchema),
    async (req, res, next) => {
      try {
        const { endpoint, keys } = req.valid.body;
        await push.saveSubscription({ endpoint, keys, userId: req.user.id });
        res.status(201).json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete('/push/subscribe', requireAuth, validate(z.object({ endpoint: z.string().max(2048) })), async (req, res, next) => {
    try {
      await push.removeSubscription({ endpoint: req.valid.body.endpoint, userId: req.user.id });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });
  return router;
}
