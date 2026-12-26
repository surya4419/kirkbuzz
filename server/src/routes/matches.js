import { Router } from 'express';
import { AppError } from '../lib/errors.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/** Public match summary (spec section 22): { id, teamA, teamB, status }. */
export const publicMatch = (m) => ({ id: String(m.id ?? m._id), teamA: m.teamA, teamB: m.teamB, status: m.status ?? 'live' });

/**
 * GET /matches, GET /matches/:id and GET /matches/:id/summary.
 * @param {object} deps
 * @param {{list: () => any, findById: (id: string) => any}} deps.matches
 * @param {(matchId: string) => Promise<object>} deps.snapshot live view of a match:
 *   { innings: [Innings], predictionWindow, lastSeq, cycle, cycleStartSeq, result }
 * @param {{latest: (matchId: string) => any}} [deps.summary] innings summaries
 */
export function matchesRouter({ matches, snapshot, summary = null }) {
  const router = Router();

  router.get(
    '/matches',
    wrap(async (req, res) => {
      res.status(200).json({ matches: (await matches.list()).map(publicMatch) });
    }),
  );

  router.get(
    '/matches/:id',
    wrap(async (req, res) => {
      const match = await matches.findById(req.params.id);
      if (!match) throw new AppError('NOT_FOUND', 404, 'Match not found');
      const view = await snapshot(String(match.id ?? match._id));
      res.status(200).json({
        match: publicMatch(match),
        innings: view.innings ?? [],
        predictionWindow: view.predictionWindow ?? null,
        lastSeq: view.lastSeq ?? 0,
        cycle: view.cycle ?? null,
        cycleStartSeq: view.cycleStartSeq ?? (view.lastSeq ?? 0) + 1,
        result: view.result ?? null,
      });
    }),
  );

  // Latest innings summary (G2), when a summary service is supplied.
  if (summary) {
    router.get(
      '/matches/:id/summary',
      wrap(async (req, res) => {
        const match = await matches.findById(req.params.id);
        if (!match) throw new AppError('NOT_FOUND', 404, 'Match not found');
        const id = String(match.id ?? match._id);
        // Finished innings of the current cycle, so summaries lost on a restart are rebuilt.
        const view = summary.list ? await snapshot(id) : null;
        const ended = (view?.innings ?? []).filter((i) => i.status === 'ended').map((i) => i.innings);
        const summaries = summary.list ? await summary.list(id, { cycle: view?.cycle ?? null, ended }) : [];
        const latest = summaries[0] ?? summary.latest(id);
        if (!latest) throw new AppError('NOT_FOUND', 404, 'No innings summary yet');
        res.status(200).json({ summary: latest, summaries: summaries.length ? summaries : [latest] });
      }),
    );
  }

  return router;
}
