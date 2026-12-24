import { describe, expect, it } from 'vitest';
import {
  RateLimitedError,
  RATE_LIMITED_CODE,
  spendAttempts,
  type Clock,
  type RateLimitStore,
} from './index';

interface Consumed {
  key: string;
  windowStart: Date;
}

const at = (value: string): Clock => ({ now: () => new Date(value) });

const storeOf = (counts: Record<string, number>, consumed: Consumed[] = []): RateLimitStore => ({
  consume: async ({ key, windowStart }) => {
    consumed.push({ key, windowStart });
    return counts[key] ?? 1;
  },
});

const errorOf = async (run: () => Promise<unknown>): Promise<RateLimitedError> => {
  try {
    await run();
  } catch (error) {
    return error as RateLimitedError;
  }
  throw new Error('the call was expected to reject');
};

describe('spendAttempts', () => {
  it('allows at the limit and rejects over it with a boundary-aligned retry-after', async () => {
    const consumed: Consumed[] = [];
    const store = storeOf({ key: 2 }, consumed);

    await expect(
      spendAttempts({
        store,
        clock: at('2026-01-01T00:00:10.250Z'),
        requests: [{ key: 'key', limit: 2, windowSeconds: 60 }],
      }),
    ).resolves.toBeUndefined();
    expect(consumed).toEqual([{ key: 'key', windowStart: new Date('2026-01-01T00:00:00.000Z') }]);

    const refused = await errorOf(() =>
      spendAttempts({
        store: storeOf({ key: 3 }),
        clock: at('2026-01-01T00:00:10.250Z'),
        requests: [{ key: 'key', limit: 2, windowSeconds: 60 }],
      }),
    );
    expect(refused).toBeInstanceOf(RateLimitedError);
    expect(refused.code).toBe(RATE_LIMITED_CODE);
    expect(refused.retryAfterSeconds).toBe(50);
  });

  it('reads the clock once and never returns a zero retry-after at the end of a window', async () => {
    let reads = 0;
    const clock: Clock = {
      now: () => {
        reads += 1;
        return new Date('2026-01-01T00:00:59.999Z');
      },
    };

    const refused = await errorOf(() =>
      spendAttempts({
        store: storeOf({ key: 2 }),
        clock,
        requests: [{ key: 'key', limit: 1, windowSeconds: 60 }],
      }),
    );

    expect(reads).toBe(1);
    expect(refused.retryAfterSeconds).toBe(1);
  });

  it('spends every key even after one is already over budget', async () => {
    const consumed: Consumed[] = [];
    const counts = { a: 2, b: 1, c: 2 };
    const store: RateLimitStore = {
      consume: async ({ key, windowStart }) => {
        consumed.push({ key, windowStart });
        return counts[key as keyof typeof counts];
      },
    };

    const refused = await errorOf(() =>
      spendAttempts({
        store,
        clock: at('2026-01-01T00:00:30.000Z'),
        requests: [
          { key: 'a', limit: 1, windowSeconds: 60 },
          { key: 'b', limit: 1, windowSeconds: 60 },
          { key: 'c', limit: 1, windowSeconds: 300 },
        ],
      }),
    );

    expect(consumed.map(({ key }) => key)).toEqual(['a', 'b', 'c']);
    expect(refused.retryAfterSeconds).toBe(270);
  });

  it('uses the caller error code when provided', async () => {
    const refused = await errorOf(() =>
      spendAttempts({
        store: storeOf({ key: 2 }),
        clock: at('2026-01-01T00:00:00.000Z'),
        requests: [{ key: 'key', limit: 1, windowSeconds: 60 }],
        code: 'CUSTOM_LIMIT',
      }),
    );
    expect(refused.code).toBe('CUSTOM_LIMIT');
  });

  it.each([
    ['empty requests', () => spendAttempts({ store: storeOf({}), clock: at('2026-01-01T00:00:00.000Z'), requests: [] })],
    ['blank key', () => spendAttempts({ store: storeOf({}), clock: at('2026-01-01T00:00:00.000Z'), requests: [{ key: '', limit: 1, windowSeconds: 60 }] })],
    ['zero limit', () => spendAttempts({ store: storeOf({}), clock: at('2026-01-01T00:00:00.000Z'), requests: [{ key: 'key', limit: 0, windowSeconds: 60 }] })],
    ['negative limit', () => spendAttempts({ store: storeOf({}), clock: at('2026-01-01T00:00:00.000Z'), requests: [{ key: 'key', limit: -1, windowSeconds: 60 }] })],
    ['fractional limit', () => spendAttempts({ store: storeOf({}), clock: at('2026-01-01T00:00:00.000Z'), requests: [{ key: 'key', limit: 1.5, windowSeconds: 60 }] })],
    ['zero window', () => spendAttempts({ store: storeOf({}), clock: at('2026-01-01T00:00:00.000Z'), requests: [{ key: 'key', limit: 1, windowSeconds: 0 }] })],
    ['negative window', () => spendAttempts({ store: storeOf({}), clock: at('2026-01-01T00:00:00.000Z'), requests: [{ key: 'key', limit: 1, windowSeconds: -1 }] })],
    ['invalid clock', () => spendAttempts({ store: storeOf({}), clock: at('not-a-date'), requests: [{ key: 'key', limit: 1, windowSeconds: 60 }] })],
  ])('rejects %s', async (_name, run) => {
    await expect(run()).rejects.toMatchObject({ code: 'RATE_LIMIT_CONFIG_INVALID' });
  });

  it('rejects a malformed store count', async () => {
    const store: RateLimitStore = { consume: async () => Number.NaN };
    await expect(
      spendAttempts({
        store,
        clock: at('2026-01-01T00:00:00.000Z'),
        requests: [{ key: 'key', limit: 1, windowSeconds: 60 }],
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMIT_CONFIG_INVALID' });
  });
});
