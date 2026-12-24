# ADR-0002: Add `@naulabsco/rate-limit` as a fifth package

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

Two known consumers each implement fixed-window throttling around their own endpoints: a store-backed
counter, key digests, multi-key attempt spending, retry-after errors and an atomic SQL increment. The
duplicated mechanism drifts and risks hashing or storage mistakes. `docs/spec.md` previously committed
to exactly four packages and listed rate limiting with consumer-owned concerns, so a fifth package
needed an explicit decision.

The rule of three asks for a third real consumer before extracting a library. Here the mechanism is
already duplicated by two consumers and its contract is narrow; waiting for a third would keep a
security-sensitive counting primitive duplicated. The boundary is kept deliberately small so it does not
become a home for policy.

## Decision

Add `@naulabsco/rate-limit` as a fifth package carrying mechanism only:

- `RateLimitStore` is a port: the consumer supplies the atomic counter storage.
- The package owns fixed-window math, a one-clock-read retry-after, SHA-256 key digesting, spend-all-key
  semantics, `RateLimitedError` with an overridable code, an optional Nest guard/decorator, and
  reference SQL plus an emit helper.
- The consumer owns policy names, limits and windows, identity extraction and proxy trust, route
  selection, schema/migrations/grants/RLS/cleanup, the HTTP envelope/filter mapping, the `Retry-After`
  response header and the error-code mapping. The package never executes SQL or opens a database
  connection.
- `@naulabsco/auth-core` gains an optional zero-dependency attempt-limiter seam; consumers adapt the
  rate-limit package to it or leave it absent. The packages do not depend on each other.
- The five packages share one fixed changeset version group and the existing reference-SQL/emit-helper
  pattern.

The Nest guard and decorator are included in the package surface; `@nestjs/common` and `@nestjs/core`
are peers for that part of the API. Core modules and ports remain framework-free.

## Consequences

- Rate-limit policy stays local to each consumer; changing a limit or identity requires no package
  release.
- Adding an HTTP guard or fixing the atomic counter SQL is shared work in one place.
- A new package joins the workspace build, pack-smoke and trusted-publisher release prerequisites;
  those are wired in the packaging slice.
