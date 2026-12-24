import { RateLimitConfigError, RateLimitedError } from './errors';
import type { Clock } from './ports/clock';
import type { RateLimitStore } from './ports/rate-limit-store';

export interface RateLimitRequest {
  readonly key: string;
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface SpendAttemptsInput {
  readonly store: RateLimitStore;
  readonly clock: Clock;
  readonly requests: readonly RateLimitRequest[];
  readonly code?: string;
}

const windowStartAt = (nowMs: number, windowMs: number): Date =>
  new Date(Math.floor(nowMs / windowMs) * windowMs);

const validateRequest = (request: RateLimitRequest, index: number): void => {
  if (typeof request.key !== 'string' || request.key.length === 0) {
    throw new RateLimitConfigError({ invalid: `requests[${index}].key` });
  }
  if (!Number.isInteger(request.limit) || request.limit <= 0) {
    throw new RateLimitConfigError({ invalid: `requests[${index}].limit` });
  }
  if (!Number.isFinite(request.windowSeconds) || request.windowSeconds <= 0) {
    throw new RateLimitConfigError({ invalid: `requests[${index}].windowSeconds` });
  }
};

/**
 * Spends every key in one fixed-window operation. One clock read sets both windows and retry-after,
 * so a read straddling a boundary cannot emit a zero hint. A refusal waits for the slowest refused
 * window, and no key is skipped just because another is already over budget.
 */
export const spendAttempts = async ({
  store,
  clock,
  requests,
  code,
}: SpendAttemptsInput): Promise<void> => {
  if (requests.length === 0) throw new RateLimitConfigError({ invalid: 'requests' });
  requests.forEach(validateRequest);

  const nowMs = clock.now().getTime();
  if (!Number.isFinite(nowMs)) throw new RateLimitConfigError({ invalid: 'clock.now' });

  const results = await Promise.all(
    requests.map(async (request) => {
      const windowMs = request.windowSeconds * 1000;
      const windowStart = windowStartAt(nowMs, windowMs);
      const count = await store.consume({ key: request.key, windowStart });
      if (typeof count !== 'number' || !Number.isFinite(count)) {
        throw new RateLimitConfigError({ invalid: 'store.consume' });
      }
      return {
        allowed: count <= request.limit,
        retryAfterSeconds: Math.ceil((windowStart.getTime() + windowMs - nowMs) / 1000),
      };
    }),
  );

  const refused = results.filter((result) => !result.allowed);
  if (refused.length > 0) {
    throw new RateLimitedError({
      retryAfterSeconds: Math.max(...refused.map((result) => result.retryAfterSeconds)),
      ...(code === undefined ? {} : { code }),
    });
  }
};
