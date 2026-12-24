import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RateLimitConfigError,
  RateLimitGuard,
  RateLimitModule,
  type RateLimitOptions,
} from '../index';

const options = (): RateLimitOptions => ({
  store: { consume: async () => 1 },
  clock: { now: () => new Date('2026-01-01T00:00:00.000Z') },
  policies: { reads: { limit: 10, windowSeconds: 60 } },
  resolveKeys: () => ['subject-1'],
});

const apps: INestApplicationContext[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('RateLimitModule', () => {
  it('provides and exports the guard', async () => {
    const app = await NestFactory.createApplicationContext(RateLimitModule.forRoot(options()), {
      logger: false,
      abortOnError: false,
    });
    apps.push(app);
    expect(app.get(RateLimitGuard)).toBeInstanceOf(RateLimitGuard);
  });

  it.each([
    ['missing store', { ...options(), store: undefined }],
    ['missing clock', { ...options(), clock: undefined }],
    ['non-function keys', { ...options(), resolveKeys: 'keys' }],
    ['missing policies', { ...options(), policies: null }],
    ['array policies', { ...options(), policies: [] }],
    ['blank policy name', { ...options(), policies: { ' ': { limit: 1, windowSeconds: 60 } } }],
    ['zero limit', { ...options(), policies: { reads: { limit: 0, windowSeconds: 60 } } }],
    ['negative window', { ...options(), policies: { reads: { limit: 1, windowSeconds: -1 } } }],
    ['blank code', { ...options(), code: ' ' }],
  ])('fails boot on %s', (_name, opts) => {
    expect(() => RateLimitModule.forRoot(opts as unknown as RateLimitOptions)).toThrow(RateLimitConfigError);
  });
});
