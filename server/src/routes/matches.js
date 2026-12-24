import { Router } from 'express';
import { AppError } from '../lib/errors.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/**
 * GET /matches and GET /matches/:id.
 * @param {object} deps
 * @param {{list: () => any, findById: (id: string) => any}} deps.matches
 * @param {{listForMatch: (match: object) => any}} deps.players squads lookup
 * @param {{peek: (matchId: string) => any}} deps.simulator live state (null/undefined if not running)
 * @param {{info: (matchId: string) => Promise<{lastSeq: number, cycle: number|null, cycleStartSeq: number}>}} [deps.feed]
 *   feed position, so a client can load only the current cycle and then connect with since=lastSeq
 */
export function matchesRouter({ matches, players, simulator, summary = null, isKnownMatch = null, feed = null }) {
  const router = Router();

  // GET /matches/:id/summary: latest innings summary (Req 14), when a summary service is supplied.
  if (summary) {
    router.get(
      '/matches/:id/summary',
      wrap(async (req, res) => {
        if (isKnownMatch && !(await isKnownMatch(req.params.id))) throw new AppError('NOT_FOUND', 404, 'Match not found');
        const latest = summary.latest(req.params.id);
        if (!latest) throw new AppError('NOT_FOUND', 404, 'No innings summary yet');
        res.status(200).json({ summary: latest });
      }),
    );
  }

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
      const matchId = String(match.id ?? match._id ?? req.params.id);
      const live = await simulator.peek(matchId);
      const state = live ?? match.state ?? null;
      const squads = await players.listForMatch(match);
      const position = feed ? await feed.info(matchId) : {};
      res.status(200).json({ match, state, squads, ...position });
    }),
  );

  return router;
}
