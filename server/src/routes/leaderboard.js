import { Router } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * GET /matches/:id/leaderboard[?scope=all|match] (public).
 * Responds { leaderboard: [{ rank, userId, name, points }] }.
 * scope=all (default) is all-time; scope=match is the current cycle ("this match").
 */
export function leaderboardRouter({ leaderboard }) {
  const router = Router();
  router.get('/matches/:id/leaderboard', async (req, res, next) => {
    try {
      const raw = req.query.scope;
      let scope = 'all';
      if (raw !== undefined) {
        if (raw === 'all' || raw === 'match') scope = raw;
        else throw new AppError('VALIDATION', 400, 'scope must be "all" or "match"');
      }
      res.status(200).json({ leaderboard: await leaderboard.getLeaderboard({ matchId: req.params.id, scope }) });
    } catch (err) {
      next(err);
    }
  });
  return router;
}
