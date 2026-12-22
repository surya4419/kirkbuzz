import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';

function envelope(code, message, fields) {
  const error = { code, message };
  if (fields) error.fields = fields;
  return { error };
}

/** Express error middleware: every error becomes an Error_Envelope. No stack traces in bodies. */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err instanceof AppError) {
    return res.status(err.status).json(envelope(err.code, err.message, err.fields));
  }
  if (err instanceof ZodError) {
    const fields = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return res.status(400).json(envelope('VALIDATION', 'Request validation failed', fields));
  }
  if (err && (err.code === 11000 || err.code === 'E11000')) {
    return res.status(409).json(envelope('DUPLICATE', 'Resource already exists'));
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json(envelope('VALIDATION', 'Malformed JSON body'));
  }

  console.error('Unexpected error:', err);
  return res.status(500).json(envelope('INTERNAL', 'Internal server error'));
}
