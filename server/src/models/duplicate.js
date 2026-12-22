import { AppError } from '../lib/errors.js';

export const isDuplicateKeyError = (err) =>
  Boolean(err) && (err.code === 11000 || err.code === 11001);

/** Convert an E11000 error to DUPLICATE (409); other errors pass through. */
export function mapDuplicateError(err) {
  if (isDuplicateKeyError(err)) {
    return new AppError('DUPLICATE', 409, 'Duplicate key: the document already exists');
  }
  return err;
}

/** Run a write; an E11000 rejects with DUPLICATE and the existing document is untouched. */
export async function withDuplicateMapping(write) {
  try {
    return await write();
  } catch (err) {
    throw mapDuplicateError(err);
  }
}
