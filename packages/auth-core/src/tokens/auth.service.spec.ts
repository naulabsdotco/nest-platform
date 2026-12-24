import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  AuthInvalidCredentialsError,
  AuthScopeSelectionRequiredError,
  type AuthError,
} from '../errors';
import type { AuthScope, AuthStore, LoginAttempt, RefreshRecord, StoredCredential } from '../ports/auth-store';
import type { CredentialAttempt, CredentialAttemptLimiter } from '../ports/credential-attempt-limiter';
import type { TokenService } from './token.service';
import type { RefreshService } from './refresh.service';
import { AuthService } from './auth.service';

const EMAIL = 'subject@example.com';
const SUBJECT = 'subject-1';
const MEMBER: AuthScope = { subject: SUBJECT, scope: 'example-app', role: 'member', active: true };
const ADMIN: AuthScope = { subject: SUBJECT, scope: 'other-app', role: 'admin', active: true };

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

class StoreFake {
  readonly attempts: LoginAttempt[] = [];
  readonly replaced: Array<{ subjectId: string; hash: string }> = [];
  readonly revokedFamilies: string[] = [];
  private credential: StoredCredential | null = null;
  private scopes: readonly AuthScope[] = [];
  private readonly refreshRows = new Map<string, RefreshRecord>();

  seedCredential(hash = 'argon2id$correct'): void {
    this.credential = { subjectId: SUBJECT, algo: 'argon2id', hash };
  }

  seedScopes(scopes: readonly AuthScope[]): void {
    this.scopes = scopes;
  }

  seedRefresh(token: string, familyId: string): void {
    this.refreshRows.set(sha256(token), {
      id: 'refresh-row-1',
      familyId,
      subjectId: SUBJECT,
      expiresAt: new Date('2026-11-01T00:00:00.000Z'),
      usedAt: null,
      revokedAt: null,
    });
  }

  async findCredentialByEmail(): Promise<StoredCredential | null> {
    return this.credential;
  }

  async findScopesByEmail(): Promise<readonly AuthScope[]> {
    return this.scopes;
  }

  async replaceCredentialHash(subjectId: string, hash: string): Promise<void> {
    this.replaced.push({ subjectId, hash });
  }

  async recordLoginAttempt(attempt: LoginAttempt): Promise<void> {
    this.attempts.push(attempt);
  }

  async findRefreshByHash(tokenHash: string): Promise<RefreshRecord | null> {
    return this.refreshRows.get(tokenHash) ?? null;
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    this.revokedFamilies.push(familyId);
  }

  asStore(): AuthStore {
    return this as unknown as AuthStore;
  }
}

class VerifierFake {
  dummyChecks = 0;

  constructor(
    private readonly password: string,
    private readonly rehash?: string,
  ) {}

  async verify(_credential: StoredCredential, presented: string): Promise<{ ok: boolean; rehash?: string }> {
    if (presented !== this.password) return { ok: false };
    return this.rehash === undefined ? { ok: true } : { ok: true, rehash: this.rehash };
  }

  async verifyDummy(): Promise<void> {
    this.dummyChecks += 1;
  }

  async hash(password: string): Promise<string> {
    return `argon2id$${password}`;
  }
}

class RefreshFake {
  readonly issued: Array<{
    subjectId: string;
    scope?: string;
    userAgent?: string;
    ip?: string;
    familyId?: string;
  }> = [];

  async issue(input: string | { subjectId: string; scope?: string; userAgent?: string; ip?: string; familyId?: string }): Promise<{
    token: string;
    expiresAt: Date;
  }> {
    const request = typeof input === 'string' ? { subjectId: input } : input;
    this.issued.push(request);
    return { token: `refresh:${request.subjectId}`, expiresAt: new Date('2026-11-01T00:00:00.000Z') };
  }

  async rotate(): Promise<{ accessInput: { familyId: string; subjectId: string }; refreshToken: string }> {
    return { accessInput: { familyId: 'family-1', subjectId: SUBJECT }, refreshToken: 'rotated-refresh-token' };
  }
}

const tokens = {
  issueAccess: (sub: string) => ({ accessToken: `access:${sub}`, expiresIn: 900 }),
} as unknown as TokenService;

const serviceOver = (
  store: StoreFake,
  verifier: VerifierFake,
  refresh = new RefreshFake(),
  attemptLimiter?: CredentialAttemptLimiter,
): AuthService =>
  new AuthService({
    store: store.asStore(),
    verifier: verifier as never,
    tokens,
    refresh: refresh as unknown as RefreshService,
    ...(attemptLimiter === undefined ? {} : { attemptLimiter }),
  });

const errorOf = async (run: () => Promise<unknown>): Promise<AuthError> => {
  try {
    await run();
  } catch (error) {
    return error as AuthError;
  }
  throw new Error('the call was expected to reject');
};

describe('AuthService.login', () => {
  it('a valid credential returns an access token, a refresh token and the resolved scope', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER]);

    const result = await serviceOver(store, new VerifierFake('correct')).login({
      email: EMAIL,
      password: 'correct',
      ip: '203.0.113.7',
    });

    expect(result).toEqual({
      accessToken: `access:${SUBJECT}`,
      expiresIn: 900,
      refreshToken: `refresh:${SUBJECT}`,
      scope: MEMBER,
    });
  });

  it('forwards the resolved scope, user agent and ip to the refresh row', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER, ADMIN]);
    const refresh = new RefreshFake();

    await serviceOver(store, new VerifierFake('correct'), refresh).login({
      email: EMAIL,
      password: 'correct',
      scope: ADMIN.scope,
      ip: '203.0.113.7',
      userAgent: 'agent/1',
    });

    expect(refresh.issued).toEqual([
      { subjectId: SUBJECT, scope: 'other-app', userAgent: 'agent/1', ip: '203.0.113.7' },
    ]);
  });

  it('login without ip or user agent leaves them unset on the refresh row', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER]);
    const refresh = new RefreshFake();

    await serviceOver(store, new VerifierFake('correct'), refresh).login({ email: EMAIL, password: 'correct' });

    expect(refresh.issued[0]).toMatchObject({ subjectId: SUBJECT, scope: 'example-app' });
    expect(refresh.issued[0].userAgent).toBeUndefined();
    expect(refresh.issued[0].ip).toBeUndefined();
  });

  it('caps an oversized user agent and drops a malformed ip before the refresh row', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER]);
    const refresh = new RefreshFake();

    await serviceOver(store, new VerifierFake('correct'), refresh).login({
      email: EMAIL,
      password: 'correct',
      userAgent: 'a'.repeat(600),
      ip: '1.2.3.4, 5.6.7.8',
    });

    expect(refresh.issued[0].userAgent).toHaveLength(512);
    expect(refresh.issued[0].ip).toBeUndefined();
    expect(store.attempts[0].ip).toBe('0.0.0.0');
  });

  it('an unknown email runs a dummy verify and returns the identical 401', async () => {
    const store = new StoreFake();
    const verifier = new VerifierFake('correct');

    const unknown = await errorOf(() => serviceOver(store, verifier).login({ email: EMAIL, password: 'correct' }));

    store.seedCredential();
    store.seedScopes([MEMBER]);
    const wrong = await errorOf(() => serviceOver(store, verifier).login({ email: EMAIL, password: 'wrong' }));

    expect(unknown).toBeInstanceOf(AuthInvalidCredentialsError);
    expect(verifier.dummyChecks).toBe(1);
    expect(wrong.constructor).toBe(unknown.constructor);
    expect(wrong.code).toBe(unknown.code);
  });

  it('a wrong password is refused', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER]);

    await expect(
      serviceOver(store, new VerifierFake('correct')).login({ email: EMAIL, password: 'wrong' }),
    ).rejects.toBeInstanceOf(AuthInvalidCredentialsError);
  });

  it('a scope-less subject is refused', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([]);

    await expect(
      serviceOver(store, new VerifierFake('correct')).login({ email: EMAIL, password: 'correct' }),
    ).rejects.toBeInstanceOf(AuthInvalidCredentialsError);
  });

  it('a multi-scope subject with no selection throws AuthScopeSelectionRequiredError', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER, ADMIN]);

    await expect(
      serviceOver(store, new VerifierFake('correct')).login({ email: EMAIL, password: 'correct' }),
    ).rejects.toBeInstanceOf(AuthScopeSelectionRequiredError);
  });

  it('a multi-scope subject with a valid selection logs in', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER, ADMIN]);

    const result = await serviceOver(store, new VerifierFake('correct')).login({
      email: EMAIL,
      password: 'correct',
      scope: ADMIN.scope,
    });

    expect(result.scope).toEqual(ADMIN);
  });

  it('a selection the subject does not hold is refused', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER, ADMIN]);

    await expect(
      serviceOver(store, new VerifierFake('correct')).login({
        email: EMAIL,
        password: 'correct',
        scope: 'another-app',
      }),
    ).rejects.toBeInstanceOf(AuthInvalidCredentialsError);
  });

  it('a verifier rehash upgrades the stored credential', async () => {
    const store = new StoreFake();
    store.seedCredential('bcrypt$old');
    store.seedScopes([MEMBER]);

    await serviceOver(store, new VerifierFake('correct', 'argon2id$upgraded')).login({
      email: EMAIL,
      password: 'correct',
    });

    expect(store.replaced).toEqual([{ subjectId: SUBJECT, hash: 'argon2id$upgraded' }]);
  });

  it('records every attempt with a hashed email and never the password or the plaintext email', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER]);
    const service = serviceOver(store, new VerifierFake('correct'));

    await service.login({ email: EMAIL, password: 'correct', ip: '203.0.113.7' });
    await errorOf(() => service.login({ email: EMAIL, password: 'wrong' }));

    expect(store.attempts).toHaveLength(2);
    for (const attempt of store.attempts) {
      expect(attempt.emailHash).toBe(sha256(EMAIL));
      expect(attempt.emailHash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(store.attempts.map((attempt) => attempt.outcome)).toEqual(['success', 'denied']);
    expect(JSON.stringify(store.attempts)).not.toContain('correct');
    expect(JSON.stringify(store.attempts)).not.toContain(EMAIL);
  });
});

describe('AuthService.refresh', () => {
  it('rotates the refresh and issues a new access token for its subject', async () => {
    const store = new StoreFake();

    const result = await serviceOver(store, new VerifierFake('correct')).refresh('presented-refresh');

    expect(result).toEqual({
      accessToken: `access:${SUBJECT}`,
      expiresIn: 900,
      refreshToken: 'rotated-refresh-token',
    });
  });
});

describe('AuthService.logout', () => {
  it("revokes the presented refresh token's family", async () => {
    const store = new StoreFake();
    store.seedRefresh('presented-refresh', 'family-9');

    await serviceOver(store, new VerifierFake('correct')).logout('presented-refresh');

    expect(store.revokedFamilies).toEqual(['family-9']);
  });

  it('an unknown refresh is ignored', async () => {
    const store = new StoreFake();

    await expect(
      serviceOver(store, new VerifierFake('correct')).logout('unknown-refresh'),
    ).resolves.toBeUndefined();
    expect(store.revokedFamilies).toEqual([]);
  });
});


describe('AuthService.login attempt limiter', () => {
  it.each([
    ['known', true],
    ['unknown', false],
  ])('spends the limiter before reading the credential (%s address)', async (_label, seeded) => {
    const store = new StoreFake();
    if (seeded) {
      store.seedCredential();
      store.seedScopes([MEMBER]);
    }
    const verifier = new VerifierFake('correct');
    const read = vi.spyOn(store, 'findCredentialByEmail');
    const calls: CredentialAttempt[] = [];
    const limiter: CredentialAttemptLimiter = {
      spend: async (attempt) => {
        expect(read).not.toHaveBeenCalled();
        calls.push(attempt);
      },
    };

    await serviceOver(store, verifier, new RefreshFake(), limiter)
      .login({
        email: EMAIL,
        password: 'correct',
        ip: '203.0.113.7',
      })
      .catch(() => undefined);

    expect(calls).toEqual([{ flow: 'login', email: EMAIL, ip: '203.0.113.7' }]);
    expect(read).toHaveBeenCalledOnce();
  });

  it('omits ip when the caller supplied none', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER]);
    const calls: CredentialAttempt[] = [];
    const limiter: CredentialAttemptLimiter = {
      spend: async (attempt) => {
        calls.push(attempt);
      },
    };

    await serviceOver(store, new VerifierFake('correct'), new RefreshFake(), limiter).login({
      email: EMAIL,
      password: 'correct',
    });

    expect(calls).toEqual([{ flow: 'login', email: EMAIL }]);
  });

  it('propagates a limiter refusal before any credential work or attempt record', async () => {
    const store = new StoreFake();
    store.seedCredential();
    store.seedScopes([MEMBER]);
    const verifier = new VerifierFake('correct');
    const refresh = new RefreshFake();
    const read = vi.spyOn(store, 'findCredentialByEmail');
    const verify = vi.spyOn(verifier, 'verify');
    const refusal = new Error('attempt budget spent');
    const limiter: CredentialAttemptLimiter = { spend: async () => Promise.reject(refusal) };

    await expect(
      serviceOver(store, verifier, refresh, limiter).login({ email: EMAIL, password: 'correct' }),
    ).rejects.toBe(refusal);
    expect(read).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(refresh.issued).toEqual([]);
    expect(store.attempts).toEqual([]);
  });
});
