import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { requireRole } from '../middleware/requireRole.js';
import { ACTIONS } from '../sim/simulator.js';

export const simulateBodySchema = z.object({ action: z.enum(ACTIONS) });

/**
 * POST /matches/:id/simulate (admin only) { action: start | pause | step | wicket | reset }.
 * Responds { status: "running" | "paused" }. A pause resumes by itself after 5 minutes.
 * The simulator serialises the work through the Match_Queue and rejects unknown
 * matches (404) before any state change.
 * @param {object} deps
 * @param {{simulate: (matchId: string, action: string) => Promise<{status: string, seq: number}>}} deps.simulator
 * @param {string | (() => string)} deps.secret
 * @param {{findById: (id: string) => any}} deps.users
 */
export function simulateRouter({ simulator, secret, users }) {
  const router = Router();
  const requireAuth = createRequireAuth({ secret, findUserById: (id) => users.findById(id) });

  router.post(
    '/matches/:id/simulate',
    requireAuth,
    requireRole('admin'),
    validate(simulateBodySchema),
    async (req, res, next) => {
      try {
        const { status, seq } = await simulator.simulate(req.params.id, req.valid.body.action);
        res.status(200).json({ status, seq });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
