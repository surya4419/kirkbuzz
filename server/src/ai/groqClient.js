/**
 * Groq client for the optional detailed commentary (OpenAI-compatible chat API).
 * Disabled cleanly when GROQ_API_KEY is unset. The key goes in a header and is
 * never logged. Every call is bounded by a timeout and the daily budget; a 429
 * pauses calls until the provider's Retry-After (or one minute) has passed.
 */
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
export const GROQ_TIMEOUT_MS = 20_000;

/** POST one chat completion; resolves the reply text or throws { status }. */
export async function groqTransport({ system, prompt, model, apiKey, signal, options = {} }) {
  const { temperature = 0.8, maxTokens = 2000, jsonMode = true, reasoningEffort } = options;
  const res = await fetch(GROQ_URL, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
  });
  if (!res.ok) {
    const err = new Error(`Groq HTTP ${res.status}`);
    err.status = res.status;
    err.retryAfterSec = Number(res.headers.get('retry-after')) || null;
    throw err;
  }
  const body = await res.json();
  const text = body?.choices?.[0]?.message?.content;
  if (typeof text !== 'string') throw new Error('Groq reply had no text');
  return text;
}

/**
 * @returns {{ enabled: () => boolean, generate: ({ system, prompt }) => Promise<{ ok: true, text } | { ok: false, reason }> }}
 */
export function createGroqClient({
  getConfig = () => process.env,
  transport = groqTransport,
  budget = null,
  log = (line) => console.warn(line),
  now = () => Date.now(),
  timeoutMs = GROQ_TIMEOUT_MS,
  model: fixedModel = null, // overrides GROQ_MODEL (e.g. a separate moderation model)
  options = {}, // transport options: temperature, maxTokens, jsonMode, reasoningEffort
  label = 'groq',
} = {}) {
  let pausedUntil = 0;
  let lastLog = 0;
  const warn = (line) => {
    if (now() - lastLog < 60_000) return; // at most one failure line a minute
    lastLog = now();
    try {
      log(line);
    } catch {
      /* logging never affects a call */
    }
  };
  const enabled = () => Boolean((getConfig() ?? {}).GROQ_API_KEY);

  async function generate({ system, prompt, timeoutMs: callTimeoutMs } = {}) {
    const cfg = getConfig() ?? {};
    if (!cfg.GROQ_API_KEY) return { ok: false, reason: 'NO_KEY' };
    if (now() < pausedUntil) return { ok: false, reason: 'PAUSED' };
    if (budget && !(await budget.tryReserve())) return { ok: false, reason: 'BUDGET' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), callTimeoutMs ?? timeoutMs);
    try {
      const model = fixedModel || cfg.GROQ_MODEL || DEFAULT_GROQ_MODEL;
      const text = await transport({ system, prompt, model, apiKey: cfg.GROQ_API_KEY, signal: controller.signal, options });
      await budget?.record();
      return { ok: true, text };
    } catch (err) {
      await budget?.record(); // a failed call still used quota
      if (err?.status === 429) pausedUntil = now() + (err.retryAfterSec ?? 60) * 1000;
      const reason = controller.signal.aborted ? 'TIMEOUT' : err?.status ? `HTTP_${err.status}` : 'ERROR';
      warn(`[${label}] call failed: reason=${reason}${err?.status === 401 ? ' (check GROQ_API_KEY)' : ''}${err?.status === 404 ? ' (check GROQ_MODEL)' : ''}`);
      return { ok: false, reason };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    enabled,
    generate,
    announce() {
      const cfg = getConfig() ?? {};
      try {
        log(`[groq] detailed commentary ${cfg.GROQ_API_KEY ? `on, model=${cfg.GROQ_MODEL || DEFAULT_GROQ_MODEL}` : 'off: GROQ_API_KEY not set'}`);
      } catch {
        /* ignore */
      }
    },
  };
}
