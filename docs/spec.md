# Spec: nest-platform

| | |
| --- | --- |
| **Status** | Proposed |
| **License** | MIT |
| **Registry** | public npm, scope `@naulabsco` |
| **Packages** | `@naulabsco/config`, `@naulabsco/logging`, `@naulabsco/errors`, `@naulabsco/auth-core`, `@naulabsco/rate-limit` |
## 1. Objective

Publish the shared mechanism two or more NestJS products would otherwise each rebuild — environment
loading, logging, an error taxonomy, authentication primitives, and fixed-window rate limiting — as a
small, consumer-agnostic package set. Build the mechanism once; let a consumer own every decision
specific to it. Five packages ship here; see [ADR-0002](adr/0002-rate-limit-package-boundary.md) for
the rate-limit boundary and why a fifth package was accepted.

**Most important property:** a package carries mechanism only — every consumer decision is injected through a port or a serializer, never compiled in.
## 2. Package contract (public surface)

Only `src/index.ts` and the framework-free `src/domain.ts` and `src/application.ts` subpaths are exported; anything else may change in a patch. Each package ships **dual ESM + CJS**: `exports` carries `import`, `require` and the `@naulabsco/source` dev condition, each with a `dist` fallback; the build emits both formats plus declarations and source maps.
### `@naulabsco/config`

```ts
type EnvReader = Record<string, string | undefined>;
class ConfigValidationError extends Error { readonly code = 'CONFIG_INVALID'; readonly missing: readonly string[] }
function loadEnv<T>(schema: z.ZodType<T>, raw?: EnvReader): T;
const APP_CONFIG: InjectionToken<unknown>;
function createConfigModule<T>(schema: z.ZodType<T>, opts?: { raw?: EnvReader }): DynamicModule;
```

The schema is the consumer's; the package owns parse, fail-at-boot and the token. A failure names the
missing keys and never echoes their values.
### `@naulabsco/logging`

```ts
const CORRELATION_HEADER = 'x-correlation-id';
const DEFAULT_REDACT_PATHS: readonly string[];
const LOG_FIELDS: readonly ['event', 'correlationId', 'outcome'];
interface AutoEvents { request?: string; message?: string }
interface MicroserviceLoggerOptions { genReqId?: (context: ExecutionContext) => string | Buffer | readonly string[] }
interface LoggerOptions { service: string; level?: string; correlationHeader?: string; redactExtra?: readonly string[]; contextFields?: readonly string[]; microservice?: boolean | MicroserviceLoggerOptions; autoEvents?: AutoEvents; customAttributeKeys?: { responseTime?: string }; destination?: DestinationStream }
function createLoggerModule(opts: LoggerOptions): DynamicModule;
function correlationMiddleware(opts?: { header?: string }): RequestHandler;
function currentCorrelationId(logger: PinoLogger, key?: string): string | undefined;
```

Field names are the contract. A consumer adds context fields and redactions; it cannot remove a
default redaction path. `contextFields` reads HTTP request fields and, with `microservice`, message
data; a field that shadows a reserved, automatic, base or module name is ignored on both.
`microservice: true` gives a non-HTTP message handler the same correlation
id and `durationMs` through the `nestjs-pino` message seam; the handler binds its own context fields
with `PinoLogger.assign`.
### `@naulabsco/errors`

```ts
abstract class DomainError extends Error { abstract readonly code: string; readonly criteria?: unknown; constructor(criteria?: unknown, message?: string) }
abstract class ApplicationError extends Error {
  readonly statusCode: number; readonly code: string; readonly criteria?: unknown;
  static fromDomain(e: unknown): ApplicationError;             // the only domain→application translation
}
class InfrastructureError extends ApplicationError {}          // 500; detail never serialized
class NotFoundError extends ApplicationError {}                // 404
class ConflictError extends ApplicationError {}                // 409
class ValidationError extends ApplicationError {}              // 400
class UnauthorizedError extends ApplicationError {}            // 401
class ForbiddenError extends ApplicationError {}               // 403
interface ErrorRequest { readonly method: string; readonly path: string }
interface EnvelopeSerializer { serialize(error: ApplicationError, req: ErrorRequest, timestamp: string): unknown }
function defaultEnvelopeSerializer(): EnvelopeSerializer;
class HttpExceptionFilter implements ExceptionFilter { constructor(serializer: EnvelopeSerializer) }
function createExceptionFilter(serializer: EnvelopeSerializer): Type<ExceptionFilter>;
```

The envelope shape is the consumer's. The filter maps `ApplicationError` to its status/code/criteria,
`ZodError` to 400, and anything else to a 500 `INTERNAL_ERROR` with no detail. A mapped domain error's
optional message is carried into the body; an unmapped one keeps no message or criteria. A layer picks the
narrowest entry that carries no framework: `@naulabsco/errors/domain` for `DomainError`, and
`@naulabsco/errors/application` for the rest of the taxonomy and the serializer. Neither re-exports
anything that loads `@nestjs/*`; the root entry keeps the Nest HTTP filter.
### `@naulabsco/auth-core`

```ts
// ports — the consumer implements the adapters
interface Clock { now(): Date }
interface Principal { readonly sub: string }
interface AuthScope { readonly subject: string; readonly scope: string; readonly role: string; readonly active: boolean }
interface StoredCredential { readonly subjectId: string; readonly algo: 'argon2id' | 'bcrypt'; readonly hash: string }
interface RefreshRecord { readonly id: string; readonly familyId: string; readonly subjectId: string; readonly expiresAt: Date; readonly usedAt: Date | null; readonly revokedAt: Date | null; readonly scope?: string | null }
interface ResetRecord { readonly id: string; readonly subjectId: string; readonly expiresAt: Date; readonly consumedAt: Date | null }
interface LoginAttempt { readonly emailHash: string; readonly ip: string; readonly outcome: string; readonly reason?: string }
interface NewSubject { readonly email: string; readonly credential: { readonly algo: 'argon2id' | 'bcrypt'; readonly hash: string }; readonly scopes: readonly { readonly scope: string; readonly role: string; readonly active?: boolean }[] }
interface AuthStore { /* findCredentialByEmail, findScopesByEmail, createSubject? (one transaction), replaceCredentialHash, issueRefresh, findRefreshByHash, markRefreshUsed, revokeRefreshFamily, revokeRefreshForSubjects, issueResetToken, findResetToken, consumeResetToken, recordLoginAttempt */ }
interface UnitOfWork { transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> }   // optional reset-flow seam
interface ScopeResolver<TScope extends AuthScope = AuthScope> { resolve(sub: string): Promise<TScope | null> }
interface PermissionCatalogue { grantsFor(scope: string, role: string): Promise<ReadonlySet<string>> }
interface PasswordPolicy { validate(password: string): void | Promise<void> }      // throws AuthPasswordPolicyError({ problems }) → 422
interface CredentialAttempt { readonly flow: 'login' | 'forgot-password'; readonly email: string; readonly ip?: string }
interface CredentialAttemptLimiter { spend(attempt: CredentialAttempt): Promise<void> }
// crypto and tokens
interface PasswordVerifier { verify(cred: StoredCredential, presented: string): Promise<{ ok: boolean; rehash?: string }>; hash(password: string): Promise<string> }
const ARGON2_OPTIONS: Readonly<{ type: 'argon2id'; memoryCost: 19456; timeCost: 2; parallelism: 1 }>;
function createPasswordVerifier(opts?: { bcrypt?: boolean }): PasswordVerifier;   // bcrypt off by default
interface TokenService { issueAccess(sub: string): { accessToken: string; expiresIn: number } }
function createTokenService(cfg: TokenConfig): TokenService;                       // pinned iss/aud/kid, alg HS256, { sub, typ: 'access' } only
class AuthService { /* login / refresh / logout; login returns tokens plus the resolved scope */ }
interface ResetLinkSink { send(input: { email: string; token: string }): Promise<void> }
// guards and decorators — route metadata lives here; forRoot registers the guards
const PUBLIC_KEY, AUTHENTICATED_KEY, PERMISSION_KEY: string;
function Public(): MethodDecorator & ClassDecorator;
function Authenticated(): MethodDecorator & ClassDecorator;
function RequirePermission(id: string): MethodDecorator & ClassDecorator;
function createJwtStrategy(opts: JwtStrategyOptions): Type<unknown>;               // alg/iss/aud required
class JwtAuthGuard implements CanActivate {}
class ScopeGuard implements CanActivate {}                                         // uses ScopeResolver<TScope>
class PermissionGuard implements CanActivate {}                                    // uses PermissionCatalogue; default deny
function assertEveryRouteGuarded(app: INestApplication): void;                     // reflection guard for the consumer's test
// module, SQL and codes
interface AuthCoreOptions { /* the six adapters, tokenConfig, lifetimes, codes?, unitOfWork?, attemptLimiter?, guardPipeline?, deferredSeams? */ }
class AuthCoreModule {
  static forRoot(opts: AuthCoreOptions): DynamicModule;                            // services, strategy and guards; slots fixed
  static assertSeamsReady(app: INestApplicationContext): void;                     // lists any still-deferred adapter seam
}
function emitAuthSql(opts: { destDir: string; utc14: string; mode?: 'write' | 'check'; direction?: 'up' | 'down' | 'both'; verify?: boolean; tables?: object; columns?: object; loginAttempt?: object }): Promise<readonly string[]>;   // writes <utc14>_<name>.sql, never executes
const AUTH_ERROR_CODES: { readonly [k: string]: string };                           // includes AUTH_REAUTH_FAILED
```

**Ownership fence.** Decorators and metadata keys live here, because the guards read them. The
consumer owns its controllers, its routes, its cookie/origin policy, its error codes, its envelope
serializer, its `AuthStore`/`ScopeResolver`/`PermissionCatalogue` adapters and its seed.
### `@naulabsco/rate-limit`

```ts
interface Clock { now(): Date }
interface RateLimitStore { consume(input: { readonly key: string; readonly windowStart: Date }): Promise<number> }
interface RateLimitRequest { readonly key: string; readonly limit: number; readonly windowSeconds: number }
class RateLimitedError extends DomainError {
  readonly retryAfterSeconds: number;
  constructor(input: { readonly retryAfterSeconds: number; readonly code?: string });
}
class RateLimitConfigError extends DomainError {}
function hashRateLimitKey(prefix: string, value: string): string;
function spendAttempts(input: { store: RateLimitStore; clock: Clock; requests: readonly RateLimitRequest[] }): Promise<void>;
const RATE_LIMITED_CODE = 'RATE_LIMITED';
interface RateLimitPolicy { limit: number; windowSeconds: number }
interface RateLimitMetadata { policy: string }
function RateLimit(input: RateLimitMetadata): MethodDecorator & ClassDecorator;
interface RateLimitOptions {
  store: RateLimitStore;
  clock: Clock;
  policies: Readonly<Record<string, RateLimitPolicy>>;
  resolveKeys(context: ExecutionContext, metadata: RateLimitMetadata): readonly string[];
  code?: string;
}
class RateLimitGuard implements CanActivate {}
class RateLimitModule { static forRoot(opts: RateLimitOptions): DynamicModule }
function emitRateLimitSql(opts: { destDir: string; utc14: string; mode?: 'write' | 'check'; direction?: 'up' | 'down' | 'both'; verify?: boolean; tables?: object }): Promise<readonly string[]>;
```

The package owns the fixed-window mechanism, one-read clock/retry-after math, SHA-256 key digests,
spend-all-keys semantics, the `RateLimitStore` port, `RateLimitedError` (default code `RATE_LIMITED`,
consumer may override it), an optional Nest guard and reference SQL. The consumer owns policy names,
limits/windows, identity extraction and proxy trust, route selection, schema/migrations/grants/cleanup,
the HTTP envelope/filter mapping and `Retry-After` response header. The package never executes SQL or
opens a database connection. `auth-core` exposes an optional zero-dependency attempt-limiter seam; a
consumer adapts the package to it or leaves it absent.
## 3. Commands

```sh
pnpm install
pnpm exec nx run-many -t lint typecheck test build      # all five packages
pnpm exec nx test auth-core                             # one package
node scripts/pack-smoke.mjs                             # import and require each packed tarball
pnpm exec changeset                                     # author a changeset
pnpm exec changeset version                             # apply bumps and changelogs
pnpm exec changeset publish --tag latest                # publish to public npm
```
## 4. Project structure

```
package.json  pnpm-workspace.yaml  nx.json  tsconfig.base.json  eslint.config.mjs  .npmrc
.changeset/                  changesets config and pending changeset files
packages/{config,logging,errors,auth-core,rate-limit}/   one package per folder, @naulabsco/<name>
packages/auth-core/  src/{index.ts,module.ts,errors.ts,config.ts}  src/{ports,crypto,tokens,guards}/
                      sql/  versioned reference SQL — never executed here
                      bin/emit-auth-sql.mjs   copies sql/* into a consumer migration directory
packages/rate-limit/  src/{index.ts,errors.ts,ports,core,nest}/  sql/  bin/emit-rate-limit-sql.mjs
.github/workflows/{ci,release}.yml     docs/spec.md  README.md  CLAUDE.md  AGENTS.md  LICENSE
```

Layering is enforced by folder-scoped ESLint: `ports/**` imports no Nest and no driver; a deep import
outside a package's `src/index.ts` fails.
## 5. Code style

Public surface is a contract; deep imports are a review failure. No consumer nouns in an export —
`subject`, `scope`, `role`, `permission` are the vocabulary — and named errors, one per failure mode, no
bare `new Error(...)`. Fail closed: a missing config key fails boot, an unannotated route is denied, an
unknown scheme is refused, a reused refresh token revokes the family. Prefer a dependency over a
hand-rolled abstraction; a new abstraction states why it could not be one. Comments explain why, never
what.
## 6. Testing strategy

- **Unit** (nothing): env parse/fail-boot; redaction; envelope serialization; `fromDomain`; guard order;
  `@Public`; default-deny; `{ sub, typ }`-only token; alg/iss/aud rejection; argon2id round-trip; bcrypt
  refusal when off; refresh reuse inside/outside grace; reset single-use.
- **Contract** (nothing): the `import`, `require` and `source` conditions resolve for every package; only
  `src/index.ts` is public; the ESM and CJS builds expose the same surface.
- **Integration** (its own container): the reference SQL applies cleanly to a throwaway `postgres:17`;
  `emitAuthSql` and `emitRateLimitSql` write the expected files; concurrent counter increments lose none.
- **Consumer smoke** (its own container): a fixture app `require()`s and `import`s each packed tarball
  and boots; the matrix pins the consumer majors.

**Real Postgres, never a mocked driver** — for the SQL-apply test only; the package never runs
migrations, it proves its SQL parses and applies.
## 7. Boundaries

**Always** — pin `algorithms`, `issuer`, `audience`, `ignoreExpiration` as required strategy options;
argon2id for passwords, SHA-256 for ≥256-bit secrets, timing-safe compares; ship authentication tables as
versioned SQL plus an emit helper, with the consumer owning the migration; semver + changesets with exact
pins; take the consumer seams (`AuthStore`, `ScopeResolver`, `PermissionCatalogue`, the code map, the
envelope serializer, `Clock`, `PasswordPolicy`) as inputs.
**Ask first** — a fifth package; a breaking export or major bump; enabling bcrypt by default; any change
the security review flags.
**Never** — compile consumer specifics into a package (the scope model, roles/permissions, claims beyond
`{ sub, typ }`, error codes, envelope shape, rate-limit policy/limits/identities, mailer/storage/outbox/metrics); a package that
runs a migration or connects with an elevated role; a second password scheme on by default; a JWT reset
token; a scope claim in a token; logging a credential, a token, a raw SQL parameter or a reset token; a
deep import path.
## 8. Versioning, release and smoke

The five packages share one version (one changesets `fixed` group) so a partial upgrade cannot happen;
consumers pin exact versions. `main` is protected and only takes pull requests: with pending changesets
the release workflow opens and updates a `chore(release): version packages` pull request from
`changeset-release/main`, and no version commit is pushed to `main`. Merging that pull request leaves no
pending changesets, so the publish job builds and publishes the five packages with `changeset publish`
to public npm with provenance. Publishing uses npm trusted publishing: GitHub OIDC (`id-token: write`)
in the `npm-publish` environment, no stored token, and the job fails before publishing when a package
has no trusted publisher. The `@naulabsco` npm organisation, a trusted publisher for each of the five
packages (org `naulabsdotco`, repo `nest-platform`, workflow `release.yml`, environment `npm-publish`,
allowed action `npm publish`) and a fine-grained `RELEASE_TOKEN` (contents + pull-requests write, so CI
runs on the release pull request) are human-owned prerequisites for the first publish; Actions must
also be allowed to create pull requests at organisation and repository level. The `NPM_TOKEN` secret and
token are retired. CI packs the five
packages and installs the tarballs into a small fixture app that boots, so a missing `dist` file, a
missing export condition or a stripped import fails CI rather than a consumer.
## 9. Success criteria

- `pnpm exec nx run-many -t lint typecheck test build` is green; `pack-smoke` is green.
- A consumer builds and boots against the pinned published versions; installing a package is the only
  integration step.
- A grep for a consumer product or domain noun across every public export is empty.
- `emitAuthSql` writes `<utc14>_<name>.sql` into a consumer directory and refuses to overwrite.
- `auth-core` passes the security review before any publish.
## 10. Decisions (resolved)

- **Tooling/format:** pnpm + Nx; dual ESM + CJS (`import` + `require` + `@naulabsco/source` conditions);
  declaration files and source maps emitted. Public MIT, scope `@naulabsco`, repo
  `naulabsdotco/nest-platform`.
- **Reference SQL:** ships `subject`, `subject_credential`, `refresh_token`, `password_reset_token`,
  `login_attempt` only (a scope/membership table does not ship here); `email` is `citext`; `login_attempt`
  is not partitioned.
- **Codes:** scope selection is `AUTH_SCOPE_SELECTION_REQUIRED` (400); re-auth is `AUTH_REAUTH_FAILED`;
  no vendor-style naming anywhere.
- **Guards:** `forRoot` registers them as global guards, ordered `JwtAuth → Scope → Permission`.
- **Tests:** Vitest; SQL-apply uses testcontainers; `login` returns tokens plus the resolved scope; the
  consumer contract stays in-repo. A human creates the `@naulabsco` npm org and configures a trusted
  publisher per package before the first publish.
- **Rate limit boundary:** `@naulabsco/rate-limit` is a fifth package of mechanism only; policy,
  identities, limits, storage migration and envelope mapping stay with the consumer. See
  [ADR-0002](adr/0002-rate-limit-package-boundary.md).
