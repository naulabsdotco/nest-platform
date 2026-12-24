import type { ExecutionContext, Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import {
  RateLimit,
  RateLimitConfigError,
  RateLimitGuard,
  hashRateLimitKey,
  type Clock,
  type RateLimitOptions,
  type RateLimitStore,
} from '../index';

class UnannotatedController {
  open(): void {}
}

@RateLimit({ policy: 'reads' })
class MixedController {
  read(): void {}

  @RateLimit({ policy: 'writes' })
  write(): void {}
}

interface Consumed {
  key: string;
  windowStart: Date;
}

const contextOf = (controller: Type<unknown>, handler: (...args: never[]) => unknown): ExecutionContext =>
  ({
    getHandler: () => handler,
    getClass: () => controller,
  }) as unknown as ExecutionContext;

const optionsOf = (overrides: Partial<RateLimitOptions> = {}): RateLimitOptions => {
  const consumed: Consumed[] = [];
  const store: RateLimitStore = {
    consume: async (input) => {
      consumed.push(input);
      return 1;
    },
  };
  return {
    store,
    clock: { now: () => new Date('2026-01-01T00:00:10.000Z') },
    policies: { reads: { limit: 10, windowSeconds: 60 }, writes: { limit: 2, windowSeconds: 60 } },
    resolveKeys: () => ['subject-1', '203.0.113.1'],
    ...overrides,
  };
};

const guardOf = (options: RateLimitOptions): RateLimitGuard =>
  new RateLimitGuard(new Reflector(), options);

describe('RateLimitGuard', () => {
  it('passes an unannotated route without touching the store', async () => {
    let calls = 0;
    const store: RateLimitStore = {
      consume: async () => {
        calls += 1;
        return 1;
      },
    };
    const guard = guardOf(optionsOf({ store }));

    await expect(
      guard.canActivate(contextOf(UnannotatedController, UnannotatedController.prototype.open)),
    ).resolves.toBe(true);
    expect(calls).toBe(0);
  });

  it('spends every resolved key with the policy prefix and aligned window', async () => {
    const consumed: Consumed[] = [];
    const store: RateLimitStore = {
      consume: async (input) => {
        consumed.push(input);
        return 1;
      },
    };
    const guard = guardOf(optionsOf({ store }));

    await expect(
      guard.canActivate(contextOf(MixedController, MixedController.prototype.write)),
    ).resolves.toBe(true);

    expect(consumed).toEqual([
      { key: hashRateLimitKey('writes', 'subject-1'), windowStart: new Date('2026-01-01T00:00:00.000Z') },
      { key: hashRateLimitKey('writes', '203.0.113.1'), windowStart: new Date('2026-01-01T00:00:00.000Z') },
    ]);
  });

  it('lets a handler policy override the class policy', async () => {
    const consumed: Consumed[] = [];
    const store: RateLimitStore = {
      consume: async (input) => {
        consumed.push(input);
        return 1;
      },
    };
    const guard = guardOf(optionsOf({ store }));

    await guard.canActivate(contextOf(MixedController, MixedController.prototype.read));
    await guard.canActivate(contextOf(MixedController, MixedController.prototype.write));

    expect(consumed.map(({ key }) => key.split(':')[0])).toEqual(['reads', 'reads', 'writes', 'writes']);
  });

  it('fails closed on an unknown policy before resolving keys or touching the store', async () => {
    let resolved = 0;
    let consumed = 0;
    const guard = guardOf(
      optionsOf({
        policies: {},
        resolveKeys: () => {
          resolved += 1;
          return ['subject-1'];
        },
        store: {
          consume: async () => {
            consumed += 1;
            return 1;
          },
        },
      }),
    );

    await expect(
      guard.canActivate(contextOf(MixedController, MixedController.prototype.write)),
    ).rejects.toMatchObject({ code: 'RATE_LIMIT_CONFIG_INVALID', criteria: { policy: 'writes' } });
    expect(resolved).toBe(0);
    expect(consumed).toBe(0);
  });

  it('spends all keys and waits for the slowest refused window', async () => {
    const consumed: Consumed[] = [];
    const store: RateLimitStore = {
      consume: async (input) => {
        consumed.push(input);
        return consumed.length === 1 ? 3 : 1;
      },
    };
    const guard = guardOf(
      optionsOf({
        store,
        policies: { writes: { limit: 2, windowSeconds: 300 } },
      }),
    );

    await expect(
      guard.canActivate(contextOf(MixedController, MixedController.prototype.write)),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 290 });
    expect(consumed).toHaveLength(2);
  });

  it('passes context and metadata to resolveKeys and propagates a custom code', async () => {
    const seen: string[] = [];
    const context = contextOf(MixedController, MixedController.prototype.write);
    const guard = guardOf(
      optionsOf({
        code: 'CUSTOM_LIMIT',
        resolveKeys: (received, metadata) => {
          seen.push(`${received === context}:${metadata.policy}`);
          return ['subject-1'];
        },
        store: { consume: async () => 3 },
      }),
    );

    await expect(guard.canActivate(context)).rejects.toMatchObject({ code: 'CUSTOM_LIMIT' });
    expect(seen).toEqual(['true:writes']);
  });

  it('rejects a non-array resolver and empty keys as configuration errors', async () => {
    const guard = guardOf(
      optionsOf({
        resolveKeys: () => 'not-an-array' as unknown as readonly string[],
      }),
    );
    await expect(
      guard.canActivate(contextOf(MixedController, MixedController.prototype.write)),
    ).rejects.toBeInstanceOf(RateLimitConfigError);

    const empty = guardOf(optionsOf({ resolveKeys: () => [] }));
    await expect(
      empty.canActivate(contextOf(MixedController, MixedController.prototype.write)),
    ).rejects.toMatchObject({ code: 'RATE_LIMIT_CONFIG_INVALID' });
  });

  it('uses the clock once per request', async () => {
    let reads = 0;
    const clock: Clock = {
      now: () => {
        reads += 1;
        return new Date('2026-01-01T00:00:00.000Z');
      },
    };
    const guard = guardOf(optionsOf({ clock }));
    await guard.canActivate(contextOf(MixedController, MixedController.prototype.write));
    expect(reads).toBe(1);
  });
});
