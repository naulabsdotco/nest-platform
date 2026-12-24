export interface RateLimitConsumeInput {
  readonly key: string;
  readonly windowStart: Date;
}

export interface RateLimitStore {
  /** Atomically insert-or-increment and return the post-increment count. */
  consume(input: RateLimitConsumeInput): Promise<number>;
}
