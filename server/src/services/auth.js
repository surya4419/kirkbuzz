import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { systemClock } from '../lib/clock.js';

export const BCRYPT_ROUNDS = 10;
export const TOKEN_TTL_SEC = 7 * 24 * 60 * 60; // 604,800 (Req 6.6)

export const normaliseEmail = (email) => String(email).trim().toLowerCase();

const email = z.string({ required_error: 'email is required' }).trim().min(3).max(254).email();
const password = z.string({ required_error: 'password is required' }).min(8).max(72);

/** Unknown keys (including `role`) are stripped, so a client can never choose a role (Req 6.7). */
// The contract field is `name`. An older cached web build sent `displayName`, so that is
// accepted as a fallback rather than failing a real sign-up with "name is required".
export const signupSchema = z.preprocess(
  (body) => {
    if (!body || typeof body !== 'object' || body.name !== undefined || body.displayName === undefined) return body;
    const { displayName, ...rest } = body;
    return { ...rest, name: displayName };
  },
  z.object({
    email,
    password,
    name: z.string({ required_error: 'name is required' }).trim().min(1).max(40),
  }),
);
export const loginSchema = z.object({
  email: z.string({ required_error: 'email is required' }).trim().min(1).max(254),
  password: z.string({ required_error: 'password is required' }).min(1).max(1024),
});

/** The only shape a user may take in a response (spec section 22); never includes passwordHash. */
export function toPublicUser(user) {
  if (!user) return null;
  return {
    id: String(user.id ?? user._id),
    email: user.email,
    name: user.name ?? user.displayName ?? '',
    role: user.role === 'admin' ? 'admin' : 'fan',
  };
}

const invalidCredentials = () => new AppError('UNAUTHORIZED', 401, 'Invalid email or password');
const isDuplicateKey = (err) => Boolean(err) && (err.code === 11000 || err.code === 11001);

/**
 * Auth service.
 * @param {object} deps
 * @param {{ findByEmail(email: string): Promise<object|null>, create(doc: object): Promise<object> }} deps.users
 * @param {string | (() => string)} deps.secret JWT signing secret
 * @param {{ now(): number }} [deps.clock]
 * @param {number} [deps.rounds] bcrypt cost (tests may lower it)
 */
export function createAuthService({ users, secret, clock = systemClock, rounds = BCRYPT_ROUNDS }) {
  const getSecret = () => (typeof secret === 'function' ? secret() : secret);
  // Compared against when the email is unknown, so both failures cost the same time.
  const dummyHash = bcrypt.hashSync('krikbuzz-dummy-password', rounds);

  function issueToken(user) {
    const iat = Math.floor(clock.now() / 1000);
    return jwt.sign({ sub: String(user.id ?? user._id), iat, exp: iat + TOKEN_TTL_SEC }, getSecret(), {
      algorithm: 'HS256',
    });
  }

  return {
    async signup({ email: rawEmail, password: pw, name }) {
      const mail = normaliseEmail(rawEmail);
      if (await users.findByEmail(mail)) throw new AppError('EMAIL_TAKEN', 409, 'Email already registered');
      const passwordHash = await bcrypt.hash(pw, rounds);
      let created;
      try {
        created = await users.create({
          email: mail,
          passwordHash,
          name,
          role: 'fan',
        });
      } catch (err) {
        if (isDuplicateKey(err)) throw new AppError('EMAIL_TAKEN', 409, 'Email already registered');
        throw err;
      }
      return { token: issueToken(created), user: toPublicUser(created) };
    },

    /** Throws the same 401 for an unknown email and a wrong password (Req 6.5). */
    async login({ email: rawEmail, password: pw }) {
      const stored = await users.findByEmail(normaliseEmail(rawEmail));
      const ok = await bcrypt.compare(pw, stored?.passwordHash ?? dummyHash);
      if (!stored || !ok) throw invalidCredentials();
      return { token: issueToken(stored), user: toPublicUser(stored) };
    },
  };
}
