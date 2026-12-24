import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { RATE_LIMIT_KEY, RateLimit } from '../index';

class AnnotatedController {
  @RateLimit({ policy: 'writes' })
  write(): void {}
}

@RateLimit({ policy: 'reads' })
class ClassAnnotatedController {
  read(): void {}
}

describe('RateLimit decorator', () => {
  it('attaches metadata to a method and a class', () => {
    const reflector = new Reflector();
    expect(reflector.get(RATE_LIMIT_KEY, AnnotatedController.prototype.write)).toEqual({ policy: 'writes' });
    expect(reflector.get(RATE_LIMIT_KEY, ClassAnnotatedController)).toEqual({ policy: 'reads' });
  });

  it.each([[''], ['   ']])('refuses an empty policy %j', (policy) => {
    expect(() => RateLimit({ policy })).toThrow(TypeError);
  });

  it('refuses a non-string policy', () => {
    expect(() => RateLimit({ policy: 1 as unknown as string })).toThrow(TypeError);
    expect(() => RateLimit(undefined as unknown as { policy: string })).toThrow(TypeError);
  });
});
