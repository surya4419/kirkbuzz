import mongoose from 'mongoose';

export const MAX_POOL_SIZE = 10;

/** Connect with the small pool required for Atlas M0. */
export function connectDb(uri, extraOptions = {}) {
  return mongoose.connect(uri, { maxPoolSize: MAX_POOL_SIZE, ...extraOptions });
}
