export const DEFAULT_GEMINI_MODEL = 'gemini-2.0-flash';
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
  if (!res.ok) throw new Error(`HTTP_${res.status}`);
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
export function createGeminiClient({ getConfig = () => process.env, transport = fetchTransport } = {}) {
  async function generate({ purpose, prompt, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const cfg = getConfig() ?? {};
    const apiKey = cfg.GEMINI_API_KEY;
    if (!apiKey) return { ok: false, reason: 'NO_KEY' };
    const model = cfg.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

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
        return { ok: false, reason: controller.signal.aborted ? 'TIMEOUT' : 'ERROR' };
      }
    })();
    try {
      return await Promise.race([call, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
  return { generate };
}
