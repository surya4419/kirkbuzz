/**
 * Engine ball -> stored ball record (spec sections 5 and 8).
 *
 * The engine works with player ids and a 0-based over index. Everything after
 * the engine (database, ring buffer, WebSocket, /balls, Ask, summaries,
 * predictions) uses this record, so the conversion happens in exactly one place:
 *   - over is 1-based (over 1 is the first over)
 *   - batter / nonStriker / bowler are display names; *Id fields keep the ids
 *   - dismissal is null or { type, player, playerId }
 *   - score.target is the runs needed to win (first-innings total + 1), or null
 *   - commentarySource is 'ai' for a model-written line, 'template' for the default line;
 *     the default comes from the phrase library (hand-written pools) or a slot template,
 *     and commentaryOrigin records which. The model-written detail is aiCommentary.
 */
import { createRequire } from 'node:module';

export const COMMENTARY_SOURCES = Object.freeze(['ai', 'template']);

/** True when server/src/ai/library.json was written by a model (scripts/generate-library-ai.mjs). */
export const LIBRARY_IS_AI = (() => {
  try {
    return createRequire(import.meta.url)('../ai/library.meta.json')?.origin === 'ai';
  } catch {
    return false;
  }
})();

/**
 * Map an internal commentary origin to the contract value: 'ai' for model-written text
 * (a fresh Gemini/Groq line, or the AI-generated library), 'template' for slot templates.
 */
export const contractSource = (origin, libraryIsAi = LIBRARY_IS_AI) =>
  origin === 'gemini' || origin === 'groq' || origin === 'ai' || (origin === 'library' && libraryIsAi) ? 'ai' : 'template';

export function toBallRecord({ matchId, seq, cycle, ball, names, commentary = null, timestamp }) {
  const nameOf = (id) => (id == null ? null : (names?.get?.(id) ?? String(id)));
  const t = new Date(timestamp);
  const target = ball.score?.target;
  return {
    matchId,
    seq,
    cycle,
    innings: ball.innings,
    over: ball.over + 1,
    ball: ball.ball,
    delivery: ball.delivery,
    legal: ball.legal,
    batterId: ball.batter,
    nonStrikerId: ball.nonStriker,
    bowlerId: ball.bowler,
    batter: nameOf(ball.batter),
    nonStriker: nameOf(ball.nonStriker),
    bowler: nameOf(ball.bowler),
    runs: ball.runs,
    extras: ball.extras,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    wicket: ball.wicket,
    dismissal: ball.wicket ? { type: ball.dismissal, player: nameOf(ball.batter), playerId: ball.batter } : null,
    score: {
      runs: ball.score.runs,
      wickets: ball.score.wickets,
      overs: ball.score.overs,
      runRate: ball.score.runRate,
      target: target == null ? null : target + 1,
    },
    commentary: commentary?.text ?? '',
    commentarySource: contractSource(commentary?.source),
    commentaryOrigin: commentary?.source ?? 'template',
    timestamp: t.toISOString(),
    createdAt: t,
  };
}

/** Dismissal type of a stored ball, for both the record shape and older string values. */
export const dismissalType = (b) => (b?.dismissal == null ? null : typeof b.dismissal === 'string' ? b.dismissal : b.dismissal.type ?? null);
