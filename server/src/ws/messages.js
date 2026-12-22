export const COMMENTARY_SOURCES = ['library', 'gemini', 'template'];

function toIso(ts) {
  if (ts instanceof Date) return ts.toISOString();
  if (typeof ts === 'number' && Number.isFinite(ts)) return new Date(ts).toISOString();
  if (typeof ts === 'string' && !Number.isNaN(Date.parse(ts))) return new Date(ts).toISOString();
  return new Date().toISOString();
}

/** Build the wire `ball` message from a stored ball record (Req 7.2). */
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
    dismissal: ball.dismissal ?? null,
    score: {
      runs: score.runs,
      wickets: score.wickets,
      overs: score.overs,
      runRate: score.runRate,
      target: score.target ?? null,
    },
    commentary: ball.commentary ?? '',
    commentarySource: COMMENTARY_SOURCES.includes(ball.commentarySource)
      ? ball.commentarySource
      : 'template',
    timestamp: toIso(ball.timestamp ?? ball.createdAt),
  };
}

export const buildPingMessage = (t = Date.now()) => ({ type: 'ping', t });
export const buildPresenceMessage = (viewers) => ({ type: 'presence', viewers });
