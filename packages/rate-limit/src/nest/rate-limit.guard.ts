import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RateLimitConfigError } from '../errors';
import { spendAttempts } from '../fixed-window';
import { hashRateLimitKey } from '../key';
import type { Clock } from '../ports/clock';
import type { RateLimitStore } from '../ports/rate-limit-store';
import { RATE_LIMIT_OPTIONS } from './di';
import { RATE_LIMIT_KEY, type RateLimitMetadata, type RateLimitTarget } from './rate-limit.decorator';

export interface RateLimitPolicy {
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface RateLimitOptions {
  readonly store: RateLimitStore;
  readonly clock: Clock;
  readonly policies: Readonly<Record<string, RateLimitPolicy>>;
  /** Returns raw identity values; the guard prefixes and digests each with the policy name. */
  readonly resolveKeys: (context: ExecutionContext, metadata: RateLimitMetadata) => readonly string[];
  readonly code?: string;
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RATE_LIMIT_OPTIONS) private readonly options: RateLimitOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const metadata = this.reflector.getAllAndOverride<RateLimitMetadata | undefined>(RATE_LIMIT_KEY, [
      context.getHandler() as RateLimitTarget,
      context.getClass() as RateLimitTarget,
    ]);
    if (metadata === undefined) return true;

    if (!Object.hasOwn(this.options.policies, metadata.policy)) {
      throw new RateLimitConfigError({ policy: metadata.policy });
    }
    const policy = this.options.policies[metadata.policy];
    const values = this.options.resolveKeys(context, metadata);
    if (!Array.isArray(values)) throw new RateLimitConfigError({ invalid: 'resolveKeys' });

    const requests = values.map((value) => ({
      key: hashRateLimitKey(metadata.policy, value),
      limit: policy.limit,
      windowSeconds: policy.windowSeconds,
    }));
    await spendAttempts({
      store: this.options.store,
      clock: this.options.clock,
      requests,
      ...(this.options.code === undefined ? {} : { code: this.options.code }),
    });
    return true;
  }
}
