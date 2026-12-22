import { Router } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * GET /leaderboard[?scope=all|match&matchId=...] (public).
 * Responds { entries: [{ rank, userId, displayName, points }] }.
 */
export function leaderboardRouter({ leaderboard }) {
  const router = Router();

  router.get('/leaderboard', async (req, res, next) => {
    try {
      const scopeRaw = req.query.scope;
      let scope = 'all';
      if (scopeRaw !== undefined) {
        const s = String(scopeRaw);
        if (s === 'all') scope = 'all';
        else if (s === 'match' || s === 'this match') scope = 'match';
        else throw new AppError('VALIDATION', 400, 'Invalid scope');
      }
      const matchId = typeof req.query.matchId === 'string' ? req.query.matchId : undefined;
      const entries = await leaderboard.getLeaderboard({ scope, matchId });
      res.status(200).json({ entries });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
