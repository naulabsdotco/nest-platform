import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RateLimitConfigError, hashRateLimitKey } from './index';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

describe('hashRateLimitKey', () => {
  it('is deterministic and prefixes the SHA-256 digest', () => {
    const key = hashRateLimitKey('login:email', 'subject@example.test');
    expect(key).toBe(`login:email:${sha256('subject@example.test')}`);
    expect(hashRateLimitKey('login:email', 'subject@example.test')).toBe(key);
    expect(key).not.toContain('subject@example.test');
  });

  it('separates prefixes and values', () => {
    expect(hashRateLimitKey('a', 'x')).not.toBe(hashRateLimitKey('b', 'x'));
    expect(hashRateLimitKey('a', 'x')).not.toBe(hashRateLimitKey('a', 'y'));
  });

  it.each([
    ['', 'value'],
    ['   ', 'value'],
    ['prefix', ''],
  ])('refuses blank input %j/%j', (prefix, value) => {
    expect(() => hashRateLimitKey(prefix, value)).toThrow(RateLimitConfigError);
  });
});
