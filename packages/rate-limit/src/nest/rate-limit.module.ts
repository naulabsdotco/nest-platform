import { Module, type DynamicModule } from '@nestjs/common';
import { RateLimitConfigError } from '../errors';
import { RATE_LIMIT_OPTIONS } from './di';
import { RateLimitGuard, type RateLimitOptions } from './rate-limit.guard';

const validateOptions = (options: RateLimitOptions): void => {
  if (options === null || typeof options !== 'object') throw new RateLimitConfigError({ invalid: 'options' });
  if (options.store === undefined || options.store === null) throw new RateLimitConfigError({ invalid: 'store' });
  if (options.clock === undefined || options.clock === null) throw new RateLimitConfigError({ invalid: 'clock' });
  if (typeof options.resolveKeys !== 'function') throw new RateLimitConfigError({ invalid: 'resolveKeys' });
  if (options.policies === null || typeof options.policies !== 'object' || Array.isArray(options.policies)) {
    throw new RateLimitConfigError({ invalid: 'policies' });
  }
  for (const [name, policy] of Object.entries(options.policies)) {
    if (name.trim() === '') throw new RateLimitConfigError({ invalid: 'policies' });
    if (
      policy === null ||
      typeof policy !== 'object' ||
      !Number.isInteger(policy.limit) ||
      policy.limit <= 0 ||
      !Number.isFinite(policy.windowSeconds) ||
      policy.windowSeconds <= 0
    ) {
      throw new RateLimitConfigError({ invalid: `policies.${name}` });
    }
  }
  if (options.code !== undefined && (typeof options.code !== 'string' || options.code.trim() === '')) {
    throw new RateLimitConfigError({ invalid: 'code' });
  }
};

@Module({})
export class RateLimitModule {
  static forRoot(options: RateLimitOptions): DynamicModule {
    validateOptions(options);
    return {
      module: RateLimitModule,
      providers: [
        { provide: RATE_LIMIT_OPTIONS, useValue: options },
        RateLimitGuard,
      ],
      exports: [RATE_LIMIT_OPTIONS, RateLimitGuard],
    };
  }
}
