import { z } from 'zod';

export const REQUIRED_VARS = ['MONGODB_URI', 'JWT_SECRET', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'];

export const DEFAULT_BALL_INTERVAL_MS = 2500;
const MIN_BALL_INTERVAL_MS = 500;
const MAX_BALL_INTERVAL_MS = 3000;

const safeString = (v) => {
  try {
    return String(v);
  } catch {
    return '[unprintable]'; // e.g. objects without a prototype
  }
};
const isBlank = (v) => v === undefined || v === null || safeString(v).trim() === '';

/**
 * Parse BALL_INTERVAL_MS. Integer 500..3000 is kept; anything else gives 2500
 * with a warning. An unset or empty value gives 2500 with no warning.
 */
export function parseBallInterval(raw) {
  if (isBlank(raw)) return { value: DEFAULT_BALL_INTERVAL_MS };
  const text = safeString(raw).trim();
  const n = /^[+-]?\d+$/.test(text) ? Number(text) : NaN;
  if (Number.isSafeInteger(n) && n >= MIN_BALL_INTERVAL_MS && n <= MAX_BALL_INTERVAL_MS) {
    return { value: n };
  }
  return {
    value: DEFAULT_BALL_INTERVAL_MS,
    warning: `BALL_INTERVAL_MS "${text}" is not an integer from ${MIN_BALL_INTERVAL_MS} to ${MAX_BALL_INTERVAL_MS}; using ${DEFAULT_BALL_INTERVAL_MS}`,
  };
}

// Treat unset and empty strings the same way.
const blankToUndefined = (v) => (isBlank(v) ? undefined : typeof v === 'string' ? v.trim() : v);
const optional = (schema) => z.preprocess(blankToUndefined, schema.optional());
const required = z.preprocess(blankToUndefined, z.string());
const intString = (min, max) =>
  z.preprocess(
    blankToUndefined,
    z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(min).max(max)),
  );

export const envSchema = z.object({
  MONGODB_URI: required,
  JWT_SECRET: required,
  ADMIN_EMAIL: required,
  ADMIN_PASSWORD: required,
  PORT: intString(1, 65535).default('3000'),
  AI_DAILY_CAP: intString(0, Number.MAX_SAFE_INTEGER).default('500'),
  BALL_INTERVAL_MS: z.any().optional(),
  GEMINI_API_KEY: optional(z.string()),
  GEMINI_MODEL: optional(z.string()),
  // Optional detailed commentary via Groq (off without a key).
  GROQ_API_KEY: optional(z.string()),
  GROQ_MODEL: optional(z.string()),
  GROQ_DAILY_CAP: intString(0, Number.MAX_SAFE_INTEGER).default('900'),
  DETAIL_BATCH: intString(1, 60).default('20'),
  // Chat moderation via Groq when GROQ_API_KEY is set (Gemini otherwise).
  GROQ_MODERATION_MODEL: optional(z.string()),
  MODERATION_DAILY_CAP: intString(0, Number.MAX_SAFE_INTEGER).default('1000'),
  VAPID_PUBLIC_KEY: optional(z.string()),
  VAPID_PRIVATE_KEY: optional(z.string()),
  VAPID_SUBJECT: optional(z.string()),
  REDIS_URL: optional(z.string()),
  // Hub instances started by `npm start` (server/src/cluster.js); more than 1 needs REDIS_URL.
  WORKERS: intString(1, 8).default('1'),
});

/**
 * validateConfig(env) -> { ok: true, config, warnings } | { ok: false, missing, invalid }
 * `missing` lists required names that are unset or empty. `invalid` lists
 * other variables whose values fail validation.
 */
export function validateConfig(env = process.env) {
  const source = env ?? {};
  const missing = REQUIRED_VARS.filter((name) => isBlank(source[name]));
  const result = envSchema.safeParse(source);

  const invalid = [];
  if (!result.success) {
    for (const issue of result.error.issues) {
      const name = issue.path[0];
      if (typeof name === 'string' && !missing.includes(name) && !invalid.includes(name)) {
        invalid.push(name);
      }
    }
  }

  if (missing.length > 0 || invalid.length > 0) {
    return { ok: false, missing, invalid };
  }

  const interval = parseBallInterval(source.BALL_INTERVAL_MS);
  const { BALL_INTERVAL_MS: _ignored, ...rest } = result.data;
  const config = { ...rest, BALL_INTERVAL_MS: interval.value };
  const warnings = interval.warning ? [interval.warning] : [];
  return { ok: true, config, warnings };
}
