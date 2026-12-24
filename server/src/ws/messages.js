import { COMMENTARY_SOURCES, contractSource } from '../sim/record.js';

export { COMMENTARY_SOURCES };

function toIso(ts) {
  if (ts instanceof Date) return ts.toISOString();
  if (typeof ts === 'number' && Number.isFinite(ts)) return new Date(ts).toISOString();
  if (typeof ts === 'string' && !Number.isNaN(Date.parse(ts))) return new Date(ts).toISOString();
  return new Date().toISOString();
}

/** Wire dismissal: null or { type, player } (spec section 8). */
function wireDismissal(d) {
  if (d == null) return null;
  if (typeof d === 'string') return { type: d, player: null };
  return { type: d.type ?? null, player: d.player ?? null };
}

/**
 * Build the wire `ball` message from a stored ball record (spec section 8).
 * Used for both /ws and GET /balls, so the two always return the same objects.
 */
export function buildBallMessage(ball) {
  const score = ball.score ?? {};
  return {
    type: 'ball',
    seq: ball.seq,
    matchId: ball.matchId,
    cycle: ball.cycle ?? null,
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    delivery: ball.delivery,
    legal: Boolean(ball.legal),
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runs: ball.runs ?? 0,
    extras: ball.extras ?? 0,
    extraType: ball.extraType ?? null,
    totalRuns: ball.totalRuns ?? 0,
    wicket: Boolean(ball.wicket),
    dismissal: wireDismissal(ball.dismissal),
    score: {
      runs: score.runs,
      wickets: score.wickets,
      overs: score.overs,
      runRate: score.runRate,
      target: score.target ?? null,
    },
    commentary: ball.commentary ?? '',
    commentarySource: contractSource(ball.commentarySource),
    // Optional detailed AI line (Groq). Usually null when the ball is first sent; it follows
    // as a { type: 'commentary', seq, text } message and is included on replay.
    aiCommentary: ball.aiCommentary ?? null,
    timestamp: toIso(ball.timestamp ?? ball.createdAt),
  };
}

export const buildPingMessage = (t = Date.now()) => ({ type: 'ping', t });
export const buildPresenceMessage = (viewers) => ({ type: 'presence', viewers });
