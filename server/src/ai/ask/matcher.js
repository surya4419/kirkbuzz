// Rule matcher for Ask (Req 13.1, 13.8). Pure: question + squads -> match result.
// playerId always comes from a squad name lookup, never from Gemini text.
import { normalise } from '../normalise.js';

const FORECAST = [
  /\bwho (will|is going to|gonna|would) win/,
  /\bwho wins\b/,
  /\bpredict/,
  /\bforecast/,
  /\bwill (they|he|she|it|the|we)\b/,
  /\bwill\b.*\b(win|lose|score|get|take|hit|chase)\b/,
  /\bnext over\b/,
  /\bnext ball\b/,
  /\bgoing to (win|lose|score)\b/,
  /\bchances? of\b/,
  /\bfinal score\b/,
  /\bwill win\b/,
];

const words = (s) => normalise(s).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);

export function normaliseQuestion(q) {
  return words(q).join(' ');
}

export function isForecast(question) {
  const q = ` ${normaliseQuestion(question)} `.trim();
  return FORECAST.some((re) => re.test(q));
}

/**
 * players: [{ _id|id, name }]. Full name wins; otherwise a surname or first name
 * that identifies exactly one player. Ambiguous or unknown -> null.
 */
export function resolvePlayerId(question, players = []) {
  const qWords = words(question);
  const q = ` ${qWords.join(' ')} `;
  const list = players.map((p) => ({ id: p._id ?? p.id, tokens: words(p.name) })).filter((p) => p.id && p.tokens.length);
  const full = list.filter((p) => q.includes(` ${p.tokens.join(' ')} `));
  if (full.length === 1) return full[0].id;
  if (full.length > 1) {
    // Longest full name wins when one name contains another; otherwise ambiguous.
    full.sort((a, b) => b.tokens.length - a.tokens.length);
    return full[0].tokens.length > full[1].tokens.length ? full[0].id : null;
  }
  const set = new Set(qWords);
  const partial = list.filter((p) => p.tokens.some((t) => set.has(t)));
  return partial.length === 1 ? partial[0].id : null;
}

const has = (q, re) => re.test(q);

/**
 * Returns { kind: 'forecast' } | { kind: 'intent', intent } | { kind: 'none' }.
 */
export function matchQuestion(question, players = []) {
  if (isForecast(question)) return { kind: 'forecast' };
  const q = normaliseQuestion(question);
  const hit = (intent) => ({ kind: 'intent', intent });

  const playerId = resolvePlayerId(question, players);
  if (playerId) {
    const sixes = has(q, /\bsix(es)?\b|\bmaximums?\b/);
    const fours = has(q, /\bfours?\b/);
    if (has(q, /\bboundar/) || (sixes && fours)) return hit({ intent: 'PLAYER_BOUNDARIES', playerId, type: 'both' });
    if (sixes) return hit({ intent: 'PLAYER_BOUNDARIES', playerId, type: 'six' });
    if (fours) return hit({ intent: 'PLAYER_BOUNDARIES', playerId, type: 'four' });
    if (has(q, /\bfigures\b|\beconomy\b|\bbowl(ed|ing)?\b|\bconceded?\b/)) return hit({ intent: 'BOWLER_FIGURES', playerId });
    if (has(q, /\bwickets?\b|\bdismissed\b|\btaken\b/)) return hit({ intent: 'PLAYER_WICKETS', playerId });
    if (has(q, /\bruns?\b|\bscor(e|ed|es|ing)\b|\bmade\b|\bhow many\b/)) return hit({ intent: 'PLAYER_RUNS', playerId });
  }
  if (has(q, /\blast over\b|\bprevious over\b|\bover just\b/)) return hit({ intent: 'LAST_OVER' });
  if (has(q, /\blast wicket\b|\bfall of wicket\b|\bwho got out\b|\blatest wicket\b|\bmost recent wicket\b/)) {
    return hit({ intent: 'LAST_WICKET' });
  }
  if (has(q, /\btop scorer\b|\bhighest scorer\b|\bmost runs\b|\bleading (run )?scorer\b|\btop run\b|\bbest bat/)) {
    return hit({ intent: 'TOP_SCORER' });
  }
  if (has(q, /\bbest bowler\b|\bmost wickets\b|\btop bowler\b|\bleading wicket/)) return hit({ intent: 'BEST_BOWLER' });
  if (has(q, /\bboundar/)) return hit({ intent: 'BOUNDARY_COUNT', type: 'both' });
  if (has(q, /\bsix(es)?\b|\bmaximums?\b/)) return hit({ intent: 'BOUNDARY_COUNT', type: 'six' });
  if (has(q, /\bfours?\b/)) return hit({ intent: 'BOUNDARY_COUNT', type: 'four' });
  if (has(q, /\bextras?\b|\bwides?\b|\bno balls?\b|\bbyes?\b/)) return hit({ intent: 'EXTRAS_TOTAL' });
  if (has(q, /\brequired\b|\basking rate\b|\brrr\b|\bneed(ed|s)?\b|\bto win\b/)) return hit({ intent: 'REQUIRED_RATE' });
  if (has(q, /\bpartnership\b|\bstand\b/)) return hit({ intent: 'PARTNERSHIP' });
  if (has(q, /\brun rate\b|\brunrate\b|\brr\b|\bcrr\b/)) return hit({ intent: 'RUN_RATE' });
  if (has(q, /\bscore\b|\bscoreboard\b|\bhow many runs\b|\bwickets down\b/)) return hit({ intent: 'CURRENT_SCORE' });
  return { kind: 'none' };
}
