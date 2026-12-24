import { SetMetadata, type Type } from '@nestjs/common';

export const RATE_LIMIT_KEY = 'rate-limit:policy';

export interface RateLimitMetadata {
  readonly policy: string;
}

export type RateLimitTarget = Type<unknown> | ((...args: never[]) => unknown);

export const RateLimit = (metadata: RateLimitMetadata): MethodDecorator & ClassDecorator => {
  if (typeof metadata?.policy !== 'string' || metadata.policy.trim() === '') {
    throw new TypeError('RateLimit needs a non-empty policy name');
  }
  return SetMetadata(RATE_LIMIT_KEY, metadata);
};
