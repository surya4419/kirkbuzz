import { AppError } from '../lib/errors.js';
import { systemClock } from '../lib/clock.js';
import { createSlidingLimiter } from '../lib/limiter.js';
import { createLru } from '../lib/lru.js';
import { matchQuestion, normaliseQuestion, resolvePlayerId } from '../ai/ask/matcher.js';
import { INTENT_NAMES, parseIntent } from '../ai/ask/intents.js';
import { runQuery } from '../ai/ask/queries.js';
import { buildAnswer, refusalForecast, refusalUnknown } from '../ai/ask/answer.js';

export const ASK_LIMIT = 5;
export const ASK_WINDOW_MS = 60_000;
export const ASK_TIMEOUT_MS = 5000;

export function buildClassifyPrompt(question) {
  return (
    'You classify questions about a live cricket match into one intent. ' +
    `Allowed intents: ${INTENT_NAMES.join(', ')}. ` +
    'Reply with ONLY JSON of the form {"intent": "<ONE OF THE ALLOWED INTENTS>", "params": {}}. ' +
    'params may hold "innings" (1 or 2) for TOP_SCORER and BEST_BOWLER, "type" ("four", "six" or "both") for BOUNDARY_COUNT, ' +
    'and "playerName" (the player name exactly as written in the question) for PLAYER_RUNS and PLAYER_WICKETS. ' +
    'If the question fits no intent reply {"intent": "NONE", "params": {}}.\n' +
    `Question: ${JSON.stringify(question)}`
  );
}

/**
 * Turn Gemini text into an Intent candidate. playerId comes only from a squad
 * lookup of the name text, never from Gemini output. Returns null if unusable.
 */
export function candidateFromGemini(text, question, players) {
  let raw;
  try {
    const m = /\{[\s\S]*\}/.exec(String(text ?? ''));
    raw = m ? JSON.parse(m[0]) : null;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || typeof raw.intent !== 'string') return null;
  const params = raw.params && typeof raw.params === 'object' ? raw.params : {};
  const intent = raw.intent;
  switch (intent) {
    case 'TOP_SCORER':
    case 'BEST_BOWLER':
      return params.innings === undefined ? { intent } : { intent, innings: params.innings };
    case 'BOUNDARY_COUNT':
      return { intent, type: params.type };
    case 'PLAYER_RUNS':
    case 'PLAYER_WICKETS': {
      const name = typeof params.playerName === 'string' ? params.playerName : question;
      const playerId = resolvePlayerId(name, players) ?? resolvePlayerId(question, players);
      return { intent, playerId: playerId ?? undefined };
    }
    default:
      return { intent };
  }
}

/**
 * @param {object} deps
 * @param {{ find: Function }} deps.source ball source for queries
 * @param {{ listForMatch: (match: {id: string}) => Promise<any[]> }} deps.players
 * @param {{ generate: Function }} [deps.gemini]
 * @param {(matchId: string) => number|null} deps.lastSeq latest seq (ring buffer)
 */
export function createAskService({
  source,
  players,
  gemini = null,
  lastSeq = () => null,
  limiter,
  clock = systemClock,
  cache = createLru(500),
  timeoutMs = ASK_TIMEOUT_MS,
}) {
  const lim = limiter ?? createSlidingLimiter({ limit: ASK_LIMIT, windowMs: ASK_WINDOW_MS, clock });

  async function classify(question, squad) {
    if (!gemini) return null;
    let timer;
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, reason: 'TIMEOUT' }), timeoutMs);
      });
      const res = await Promise.race([
        Promise.resolve(gemini.generate({ purpose: 'ask', prompt: buildClassifyPrompt(question), timeoutMs })),
        timeout,
      ]);
      if (!res?.ok) return { failed: true };
      return { candidate: candidateFromGemini(res.text, question, squad) };
    } catch {
      return { failed: true };
    } finally {
      clearTimeout(timer);
    }
  }

  const publicResponse = (r) => ({ answer: r.answer, grounded: r.grounded, evidence: r.evidence });

  return {
    /** Caller has authenticated the user and length-checked `question`. */
    async ask({ userId, matchId, question }) {
      const rl = lim.check(String(userId));
      if (!rl.allowed) {
        const err = new AppError('RATE_LIMITED', 429, 'Too many questions, slow down');
        err.retryAfterSec = rl.retryAfterSec;
        throw err;
      }
      const id = String(matchId);
      const normalised = normaliseQuestion(question);
      const key = `${id}|${lastSeq(id) ?? 0}|${normalised}`;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;

      const squad = (await players.listForMatch({ id })) ?? [];
      const matched = matchQuestion(question, squad);
      if (matched.kind === 'forecast') {
        const r = publicResponse(refusalForecast());
        cache.set(key, r);
        return r;
      }

      let candidate = matched.kind === 'intent' ? matched.intent : null;
      let geminiFailed = false;
      if (!candidate) {
        const c = await classify(question, squad);
        if (c?.failed) geminiFailed = true;
        else if (c?.candidate) candidate = c.candidate;
      }

      const intent = candidate ? parseIntent(candidate) : null;
      let response;
      if (!intent) {
        response = publicResponse(refusalUnknown());
      } else {
        const names = new Map(squad.map((p) => [String(p._id ?? p.id), p.name]));
        const facts = await runQuery(source, intent, { matchId: id });
        response = publicResponse(buildAnswer(intent, facts, (pid) => names.get(String(pid)) ?? pid));
      }
      // A transient Gemini failure is not cached, so the next ask can retry classification.
      if (!(geminiFailed && !intent)) cache.set(key, response);
      return response;
    },
  };
}
