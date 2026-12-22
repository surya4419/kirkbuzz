import { AppError } from '../lib/errors.js';

/** Must run after requireAuth. A missing req.user is 401, a wrong role is 403. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new AppError('UNAUTHORIZED', 401, 'Authentication required'));
    if (!roles.includes(req.user.role)) {
      return next(new AppError('FORBIDDEN', 403, 'You do not have access to this resource'));
    }
    return next();
  };
}
