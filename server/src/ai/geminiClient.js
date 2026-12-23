export const DEFAULT_GEMINI_MODEL = 'gemini-2.0-flash';
export const PURPOSE_TIMEOUTS_MS = { moderation: 1500, commentary: 5000, ask: 5000 };
export const DEFAULT_TIMEOUT_MS = 5000;

/**
 * Default transport: Gemini REST generateContent. Returns the response text and
 * throws on any HTTP or shape error. The key goes in a header, never in a URL or log.
 */
export async function fetchTransport({ prompt, model, apiKey, signal }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
  });
  if (!res.ok) {
    // Keep only the short status enum (e.g. NOT_FOUND). The message could echo the request.
    let apiStatus;
    try {
      const s = (await res.json())?.error?.status;
      if (typeof s === 'string' && /^[A-Z_]{1,40}$/.test(s)) apiStatus = s;
    } catch {
      // body is not JSON
    }
    throw Object.assign(new Error(`HTTP_${res.status}`), { status: res.status, apiStatus });
  }
  const json = await res.json();
  const text = json?.candidates?.[0]?.content?.parts?.map((p) => p?.text ?? '').join('') ?? '';
  if (!text) throw new Error('EMPTY');
  return text;
}

/**
 * @param {object} [opts]
 * @param {() => ({ GEMINI_API_KEY?: string, GEMINI_MODEL?: string })} [opts.getConfig]
 * @param {Function} [opts.transport] ({ prompt, model, apiKey, signal }) => Promise<string>
 * @returns {{ generate: (args: { purpose: string, prompt: string, timeoutMs?: number }) => Promise<{ ok: true, text: string } | { ok: false, reason: string }> }}
 */
export const LOG_WINDOW_MS = 60_000;
export const MODEL_HINT = 'check GEMINI_MODEL and GEMINI_API_KEY';

export function createGeminiClient({
  getConfig = () => process.env,
  transport = fetchTransport,
  budget = null,
  log = (line) => console.warn(line),
  now = () => Date.now(),
} = {}) {
  // Failure log: one line per distinct (purpose, reason, status) per window, with a suppressed count.
  // Never contains the key, prompt or response body.
  const seen = new Map(); // key -> { last, suppressed }
  function logFailure(purpose, result, detail) {
    try {
      const key = `${purpose}|${result.reason}|${result.status ?? ''}`;
      const t = now();
      const entry = seen.get(key);
      if (entry && t - entry.last < LOG_WINDOW_MS) {
        entry.suppressed += 1;
        return;
      }
      let line = `[gemini] call failed: purpose=${purpose} reason=${result.reason}`;
      if (result.status !== undefined) line += ` status=${result.status}`;
      if (detail) line += ` detail=${detail}`;
      if (result.status === 400 || result.status === 404) line += ` (${MODEL_HINT})`;
      if (entry?.suppressed) line += ` (+${entry.suppressed} suppressed repeats)`;
      seen.set(key, { last: t, suppressed: 0 });
      log(line);
    } catch {
      // logging must never affect a call
    }
  }

  /** One-time startup notice: model name and whether a key exists (never the key). */
  function announce() {
    const cfg = getConfig() ?? {};
    const hasKey = Boolean(cfg.GEMINI_API_KEY);
    try {
      log(`[gemini] model=${cfg.GEMINI_MODEL || DEFAULT_GEMINI_MODEL} key=${hasKey ? 'yes' : 'no'}`);
      if (!hasKey) log('Gemini disabled: GEMINI_API_KEY not set, using library/template commentary');
    } catch {
      // ignore
    }
  }

  async function generate({ purpose, prompt, timeoutMs } = {}) {
    const cfg = getConfig() ?? {};
    const apiKey = cfg.GEMINI_API_KEY;
    if (!apiKey) return { ok: false, reason: 'NO_KEY' };
    const model = cfg.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
    timeoutMs ??= PURPOSE_TIMEOUTS_MS[purpose] ?? DEFAULT_TIMEOUT_MS;
    let day = null;
    if (budget) {
      day = budget.dayKey();
      if (!(await budget.tryReserve(day))) {
        const r = { ok: false, reason: 'BUDGET' };
        logFailure(purpose, r);
        return r;
      }
    }
    let detail;

    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ ok: false, reason: 'TIMEOUT' });
      }, timeoutMs);
    });
    const call = (async () => {
      try {
        const text = await transport({ purpose, prompt, model, apiKey, signal: controller.signal });
        if (typeof text !== 'string' || text === '') return { ok: false, reason: 'EMPTY' };
        return { ok: true, text };
      } catch (err) {
        if (controller.signal.aborted) return { ok: false, reason: 'TIMEOUT' };
        if (typeof err?.apiStatus === 'string' && /^[A-Z_]{1,40}$/.test(err.apiStatus)) detail = err.apiStatus;
        return Number.isInteger(err?.status) ? { ok: false, reason: 'ERROR', status: err.status } : { ok: false, reason: 'ERROR' };
      }
    })();
    try {
      const result = await Promise.race([call, timeout]);
      if (!result.ok) logFailure(purpose, result, detail);
      return result;
    } finally {
      clearTimeout(timer);
      if (budget) await budget.record(day);
    }
  }
  return { generate, announce };
}
