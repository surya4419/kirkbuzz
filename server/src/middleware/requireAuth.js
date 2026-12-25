import jwt from 'jsonwebtoken';
import { AppError } from '../lib/errors.js';

const unauthorized = () => new AppError('UNAUTHORIZED', 401, 'Authentication required');

/**
 * Verifies the Bearer JWT, then loads the user from the store.
 * The token only supplies the user id (`sub`); role always comes from the stored record (Req 6.7).
 * @param {{ secret: string | (() => string), findUserById: (id: string) => Promise<object|null>|object|null }} deps
 */
export function createRequireAuth({ secret, findUserById }) {
  return async function requireAuth(req, res, next) {
    try {
      const header = req.headers.authorization;
      if (typeof header !== 'string') return next(unauthorized());
      const m = /^Bearer ([^\s]+)$/.exec(header);
      if (!m) return next(unauthorized());

      let payload;
      try {
        payload = jwt.verify(m[1], typeof secret === 'function' ? secret() : secret, {
          algorithms: ['HS256'],
        });
      } catch {
        return next(unauthorized());
      }
      const id = payload && (payload.sub ?? payload.id);
      if (typeof id !== 'string' || id === '') return next(unauthorized());

      const user = await findUserById(id);
      if (!user) return next(unauthorized());

      req.user = { id: String(user.id ?? user._id), email: user.email, role: user.role, name: user.name };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
