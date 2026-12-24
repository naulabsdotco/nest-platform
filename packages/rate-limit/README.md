# @naulabsco/rate-limit

Consumer-agnostic fixed-window rate-limit primitives. The package carries mechanism only: the store,
clock, policy names, limits, identities, storage schema and HTTP envelope stay with the consumer.

## Quickstart

```ts
import { hashRateLimitKey, spendAttempts } from '@naulabsco/rate-limit';

await spendAttempts({
  store, // your atomic counter adapter
  clock: { now: () => new Date() },
  requests: [
    {
      key: hashRateLimitKey('login:email', email.toLowerCase()),
      limit: 10,
      windowSeconds: 60,
    },
    {
      key: hashRateLimitKey('login:ip', ip),
      limit: 10,
      windowSeconds: 60,
    },
  ],
});
```

`RateLimitedError` carries `retryAfterSeconds` and defaults to code `RATE_LIMITED`; a caller may pass a
custom `code` to `spendAttempts`. The consumer maps the error to its own HTTP status, header and
envelope.

## Ports

| Port | Contract |
| --- | --- |
| `RateLimitStore` | `consume({ key, windowStart }): Promise<number>` atomically inserts or increments the counter and returns the post-increment count |
| `Clock` | `now(): Date`; one call drives both the window boundary and retry-after |

## Behaviour

- Each request uses an epoch-aligned fixed window; every request in one call is spent, even when
  another key is already over budget.
- A refusal waits for the slowest refused window, so a short-window key never under-reports the wait.
- `hashRateLimitKey(prefix, value)` returns `<prefix>:<sha256(value)>`; raw identifiers should not
  reach storage.
- Empty requests, blank keys, non-positive or non-integer limits, non-positive windows, invalid clock
  values and malformed store counts fail closed with `RateLimitConfigError`
  (`RATE_LIMIT_CONFIG_INVALID`).
- No Nest imports in the core, no database driver and no bundled policy.
