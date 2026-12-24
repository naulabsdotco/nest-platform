import { createHash } from 'node:crypto';
import { RateLimitConfigError } from './errors';

/** Stores and keys are counters, not address books: an identifier enters only as its digest. */
export const hashRateLimitKey = (prefix: string, value: string): string => {
  if (typeof prefix !== 'string' || prefix.trim() === '') {
    throw new RateLimitConfigError({ invalid: 'prefix' });
  }
  if (typeof value !== 'string' || value.length === 0) {
    throw new RateLimitConfigError({ invalid: 'value' });
  }
  return `${prefix}:${createHash('sha256').update(value).digest('hex')}`;
};
