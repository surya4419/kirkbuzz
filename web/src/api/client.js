/** Error thrown for non-2xx responses; carries the parsed Error_Envelope. */
export class ApiError extends Error {
  constructor({ status, code, message, fields, retryAfter }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields ?? [];
    this.retryAfter = retryAfter ?? null;
  }
}

let tokenGetter = () => null;
let onUnauthorized = () => {};

/** Wired by the auth context so the client can attach the bearer token. */
export function configureClient({ getToken, unauthorized }) {
  if (getToken) tokenGetter = getToken;
  if (unauthorized) onUnauthorized = unauthorized;
}

/** fetch wrapper: JSON in, JSON out, errors parsed from `{ error: { code, message, fields? } }`. */
export async function api(path, { method = 'GET', body, headers = {}, signal, meta } = {}) {
  const h = { Accept: 'application/json', ...headers };
  const token = tokenGetter();
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError({ status: 0, code: 'NETWORK', message: 'Network error. Check your connection.' });
  }

  // Set by the Service_Worker when it answers from the offline cache (epoch ms), else null.
  if (meta) {
    const at = Number(res.headers.get('X-Krikbuzz-Cached-At'));
    meta.cachedAt = Number.isFinite(at) && at > 0 ? at : null;
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const e = data?.error ?? {};
    if (res.status === 401 && token) onUnauthorized();
    throw new ApiError({
      status: res.status,
      code: e.code ?? 'INTERNAL',
      message: e.message ?? 'Something went wrong',
      fields: Array.isArray(e.fields) ? e.fields : [],
      retryAfter: res.headers.get('Retry-After'),
    });
  }
  return data;
}

/** Map `error.fields` to `{ [path]: message }` for inline form errors. */
export function fieldErrors(err) {
  const out = {};
  if (err instanceof ApiError) for (const f of err.fields) if (!(f.path in out)) out[f.path] = f.message;
  return out;
}
