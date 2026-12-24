// Pure helpers for the match centre Live and Scorecard tabs (Requirements 8.8, 8.9, 15.10, 15.11, 15.13).
// No DOM access.

export const FOLLOW_THRESHOLD_PX = 80;
export const AWAY_THRESHOLD_MS = 60000;
export const LIVE_BALL_MAX_AGE_MS = 10000;

/** Distance in px between the viewport bottom and the newest ball. */
export function distanceFromNewest({ scrollHeight, scrollTop, clientHeight }) {
  return Math.max(0, scrollHeight - scrollTop - clientHeight);
}

/** Auto-scroll continues unless the user is more than 80 px above the newest ball. */
export function shouldAutoScroll(metrics) {
  return distanceFromNewest(metrics) <= FOLLOW_THRESHOLD_PX;
}

/** Balls that arrived after `seenSeq` (the newest Seq the user has seen). */
export function newBallsCount(lastSeq, seenSeq) {
  return Math.max(0, (lastSeq ?? 0) - (seenSeq ?? 0));
}

export function newBallsLabel(n) {
  return `${n} new ${n === 1 ? 'ball' : 'balls'}`;
}

/**
 * "Catch me up" decision. Returns { missed, score } when the user was away 60 s or more and at least
 * one ball arrived meanwhile, else null. `score` is the score of the newest ball.
 */
export function catchUpInfo({ awayMs, seqAtHide, lastSeq, score }) {
  if (!Number.isFinite(awayMs) || awayMs < AWAY_THRESHOLD_MS) return null;
  const missed = newBallsCount(lastSeq, seqAtHide);
  if (missed < 1) return null;
  return { missed, score: score ?? null };
}

/** Text for the catch-up banner. */
export function catchUpText(info) {
  if (!info) return '';
  const s = info.score;
  const score = s ? ` Score now ${s.runs}/${s.wickets} after ${s.overs} overs.` : '';
  return `You missed ${info.missed} ${info.missed === 1 ? 'ball' : 'balls'}.${score}`;
}

/**
 * Seq the client store starts from on a fresh load: the ball before the current cycle.
 * Without cycleStartSeq (older server) it falls back to lastSeq, i.e. live only.
 */
export function startSeqFor(snapshot) {
  const start = snapshot?.cycleStartSeq;
  if (Number.isSafeInteger(start) && start >= 1) return start - 1;
  const last = snapshot?.lastSeq;
  return Number.isSafeInteger(last) && last >= 0 ? last : 0;
}

/** Balls of the newest ball's cycle only, so a new cycle starts with a clean feed. */
export function currentCycleBalls(balls) {
  const list = balls ?? [];
  const cycle = list[list.length - 1]?.cycle;
  if (cycle == null) return list;
  return list.filter((b) => b.cycle === cycle);
}

/** True when a ball is fresh enough to announce to screen readers (skips backlog and replays). */
export function isLiveBall(ball, now = Date.now(), maxAgeMs = LIVE_BALL_MAX_AGE_MS) {
  const t = Date.parse(ball?.timestamp);
  return Number.isFinite(t) && now - t <= maxAgeMs;
}

/** AI-written commentary carries the "AI" label (commentarySource is 'ai' or 'template'). */
export const showAiLabel = (ball) => ball?.commentarySource === 'ai';
