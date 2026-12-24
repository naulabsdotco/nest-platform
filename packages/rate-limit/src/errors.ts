import { DomainError } from '@naulabsco/errors';

export const RATE_LIMITED_CODE = 'RATE_LIMITED';
export const RATE_LIMIT_CONFIG_INVALID_CODE = 'RATE_LIMIT_CONFIG_INVALID';

export class RateLimitedError extends DomainError {
  readonly code: string;
  readonly retryAfterSeconds: number;

  constructor(input: { readonly retryAfterSeconds: number; readonly code?: string }) {
    super({ retryAfterSeconds: input.retryAfterSeconds }, 'Too many requests; retry later.');
    this.retryAfterSeconds = input.retryAfterSeconds;
    this.code = input.code ?? RATE_LIMITED_CODE;
  }
}

export class RateLimitConfigError extends DomainError {
  readonly code: string;

  constructor(criteria: {
    readonly invalid?: string;
    readonly policy?: string;
    readonly detail?: string;
  }) {
    const message =
      criteria.detail ??
      (criteria.policy === undefined
        ? `Invalid rate-limit configuration: ${criteria.invalid ?? 'unknown'}`
        : `Unknown rate-limit policy: ${criteria.policy}`);
    super(criteria, message);
    this.code = RATE_LIMIT_CONFIG_INVALID_CODE;
  }
}
