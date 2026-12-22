import { Router } from 'express';
import { AppError } from '../lib/errors.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/**
 * GET /matches and GET /matches/:id.
 * @param {object} deps
 * @param {{list: () => any, findById: (id: string) => any}} deps.matches
 * @param {{listForMatch: (match: object) => any}} deps.players squads lookup
 * @param {{peek: (matchId: string) => any}} deps.simulator live state (null/undefined if not running)
 */
export function matchesRouter({ matches, players, simulator }) {
  const router = Router();

  router.get(
    '/matches',
    wrap(async (req, res) => {
      res.status(200).json({ matches: await matches.list() });
    }),
  );

  router.get(
    '/matches/:id',
    wrap(async (req, res) => {
      const match = await matches.findById(req.params.id);
      if (!match) throw new AppError('NOT_FOUND', 404, 'Match not found');
      const live = await simulator.peek(String(match.id ?? match._id ?? req.params.id));
      const state = live ?? match.state ?? null;
      const squads = await players.listForMatch(match);
      res.status(200).json({ match, state, squads });
    }),
  );

  return router;
}
