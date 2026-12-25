import { Router } from 'express';
import { AppError } from '../lib/errors.js';
import { createSlidingLimiter } from '../lib/limiter.js';
import { systemClock } from '../lib/clock.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { createAuthService, loginSchema, signupSchema, normaliseEmail } from '../services/auth.js';

export const LOGIN_FAILURE_LIMIT = 5;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;

/**
 * POST /auth/signup and POST /auth/login.
 * @param {object} deps
 * @param {object} [deps.service] prebuilt Auth service; otherwise built from users/secret/clock
 * @param {object} [deps.users] user store (findByEmail, create)
 * @param {string | (() => string)} [deps.secret] JWT secret
 * @param {{ now(): number }} [deps.clock]
 * @param {object} [deps.limiter] failed-login limiter
 */
export function authRouter({
  service,
  users,
  secret,
  clock = systemClock,
  rounds,
  limiter = createSlidingLimiter({ limit: LOGIN_FAILURE_LIMIT, windowMs: LOGIN_FAILURE_WINDOW_MS, clock }),
}) {
  const auth = service ?? createAuthService({ users, secret, clock, rounds });
  const router = Router();

  const keyFor = (req) => {
    const raw = req.body?.email;
    const mail = typeof raw === 'string' ? normaliseEmail(raw) : '';
    return `${req.ip}|${mail}`;
  };

  router.post('/auth/signup', validate(signupSchema), async (req, res, next) => {
    try {
      res.status(201).json(await auth.signup(req.valid.body));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/auth/login',
    rateLimit({ limiter, keyFn: keyFor, mode: 'peek' }),
    validate(loginSchema),
    async (req, res, next) => {
      try {
        res.status(200).json(await auth.login(req.valid.body));
      } catch (err) {
        // Only failed credentials count; successes and server errors do not (Req 6.11).
        if (err instanceof AppError && err.code === 'UNAUTHORIZED') await limiter.record(keyFor(req));
        next(err);
      }
    },
  );

  return router;
}
