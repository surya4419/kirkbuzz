import { AppError } from '../lib/errors.js';
import { systemClock } from '../lib/clock.js';
import { createSlidingLimiter } from '../lib/limiter.js';
import { createLru } from '../lib/lru.js';
import { normalise } from '../ai/normalise.js';
import { isBlocked } from '../ai/moderation.js';

export const CHAT_LIMIT = 5;
export const CHAT_WINDOW_MS = 10_000;
export const ABUSE_TIMEOUT_MS = 1500;
export const CHAT_HISTORY = 50;

/** Parse a Gemini verdict defensively. Returns true, false, or null when unclear. */
export function parseVerdict(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  try {
    const m = /\{[\s\S]*\}/.exec(s);
    if (m) {
      const v = JSON.parse(m[0]);
      if (typeof v?.abusive === 'boolean') return v.abusive;
    }
  } catch {
    // fall through to the word check
  }
  const word = s.replace(/[^a-z]/gi, ' ').trim().toLowerCase().split(/\s+/);
  const abusive = word.includes('abusive') || word.includes('abuse') || word.includes('true');
  const clean = word.includes('clean') || word.includes('safe') || word.includes('false') || word.includes('ok');
  if (abusive && !clean) return true;
  if (clean && !abusive) return false;
  return null;
}

export function buildAbusePrompt(text) {
  return (
    'You are a chat moderator for a cricket fan site. Decide whether the message below contains ' +
    'abuse, slurs, hate or harassment in English, Hindi/Hinglish or Telugu. ' +
    'Reply with ONLY this JSON and nothing else: {"abusive": true} or {"abusive": false}.\n' +
    `Message: ${JSON.stringify(text)}`
  );
}

/** Chat = { id, userId, name, text, createdAt } (spec section 22). */
const publicMessage = (m) => ({
  id: String(m.id ?? m._id),
  userId: m.userId == null ? null : String(m.userId),
  name: m.name ?? m.displayName ?? 'Fan',
  text: m.text,
  createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : new Date(m.createdAt).toISOString(),
});

/**
 * @param {object} deps
 * @param {{ create: Function, recent: (matchId: string, limit: number) => Promise<any[]> }} deps.chats
 * @param {{ findById: Function }} deps.users
 * @param {{ generate: Function }} [deps.gemini]
 * @param {(matchId: string, message: object) => void} deps.broadcastMessage
 */
export function createChatService({
  chats,
  users,
  gemini = null,
  broadcastMessage,
  limiter,
  clock = systemClock,
  blocklist,
  cache = createLru(1000),
  abuseTimeoutMs = ABUSE_TIMEOUT_MS,
}) {
  const lim = limiter ?? createSlidingLimiter({ limit: CHAT_LIMIT, windowMs: CHAT_WINDOW_MS, clock });

  async function geminiVerdict(normalised, text) {
    if (!gemini) return null;
    if (cache.has(normalised)) return cache.get(normalised);
    let timer;
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, reason: 'TIMEOUT' }), abuseTimeoutMs);
      });
      const res = await Promise.race([
        Promise.resolve(gemini.generate({ purpose: 'chat-abuse', prompt: buildAbusePrompt(text), timeoutMs: abuseTimeoutMs })),
        timeout,
      ]);
      if (!res?.ok) return null;
      const verdict = parseVerdict(res.text);
      if (verdict === null) return null;
      cache.set(normalised, verdict);
      return verdict;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    /** Caller has already trimmed and length-checked `text`. */
    async post({ userId, matchId, text, name: knownName }) {
      const rl = await lim.check(String(userId));
      if (!rl.allowed) {
        const err = new AppError('RATE_LIMITED', 429, 'Too many messages, slow down');
        err.retryAfterSec = rl.retryAfterSec;
        throw err;
      }
      const normalised = normalise(text);
      const abuse = () => new AppError('ABUSE', 422, 'Message was blocked by moderation');
      if (isBlocked(normalised, blocklist)) throw abuse();
      if ((await geminiVerdict(normalised, text)) === true) throw abuse();

      // The route passes the name it already loaded for auth; otherwise look it up.
      const name = knownName ?? (await users.findById(String(userId)))?.name ?? 'Fan';
      const stored = await chats.create({
        matchId: String(matchId),
        userId: String(userId),
        name,
        text,
        createdAt: new Date(clock.now()),
      });
      const message = publicMessage({ ...stored, name, text, userId });
      try {
        broadcastMessage(String(matchId), { type: 'chat', ...message });
      } catch {
        // a broadcast failure must not fail a stored message
      }
      return message;
    },

    /** Most recent 50 messages, ascending by creation time. Public fields only. */
    async list(matchId) {
      const rows = await chats.recent(String(matchId), CHAT_HISTORY);
      return rows
        .map(publicMessage)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
    },
  };
}
