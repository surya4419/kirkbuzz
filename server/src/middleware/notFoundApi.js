import { AppError } from '../lib/errors.js';

/** Mounted on /api after all routes: unknown API paths return 404 NOT_FOUND JSON. */
export function notFoundApi(req, res, next) {
  next(new AppError('NOT_FOUND', 404, 'Route not found'));
}
