import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { AuthInvalidTokenError, AuthRefreshReuseDetectedError } from '../errors';
import type { AuthStore, RefreshRecord, RefreshInput } from '../ports/auth-store';
import type { Clock } from '../ports/clock';
import type { AuthTransaction, UnitOfWork } from '../ports/unit-of-work';
import { sanitizeMetadata } from './request-metadata';

export interface RefreshServiceOptions {
  store: AuthStore;
  clock: Clock;
  reuseGraceSeconds: number;
  refreshTtlSeconds: number;
  // Without one, the lookup and the rotate stay separate round trips and the adapter must close the gap.
  unitOfWork?: UnitOfWork;
}

export interface RefreshIssueInput {
  subjectId: string;
  scope?: string;
  userAgent?: string;
  ip?: string;
  familyId?: string;
}

export interface RotatedRefresh {
  accessInput: { familyId: string; subjectId: string };
  refreshToken: string;
}

interface MintInput {
  familyId: string;
  subjectId: string;
  scope?: string;
  userAgent?: string;
  ip?: string;
}

const REFRESH_BYTES = 32;
const REUSE_EVENT = 'auth.refresh.reuse_detected';

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

// Rotate work returns this. Reuse never travels through the consumer's transaction as an exception,
// which an adapter may wrap or replace, skipping the revoke, the log and the typed error.
type RotationResult =
  | ({ kind: 'rotated' } & RotatedRefresh)
  | { kind: 'reuse'; familyId: string; subjectId: string };

const rotatedResult = (rotated: RotatedRefresh): RotationResult => ({ kind: 'rotated', ...rotated });

export class RefreshService {
  private readonly logger = new Logger(RefreshService.name);

  constructor(private readonly opts: RefreshServiceOptions) {}

  // A plain subject id is the original signature: it issues without request metadata.
  async issue(input: string | RefreshIssueInput): Promise<{ token: string; expiresAt: Date }> {
    const request = typeof input === 'string' ? { subjectId: input } : input;
    return this.mint({
      ...request,
      ...sanitizeMetadata(request),
      familyId: request.familyId ?? randomUUID(),
    });
  }

  async rotate(presented: string): Promise<RotatedRefresh> {
    const work = (tx?: AuthTransaction): Promise<RotationResult> => this.rotateWithin(presented, tx);
    const result =
      this.opts.unitOfWork === undefined ? await work() : await this.opts.unitOfWork.transaction(work);
    if (result.kind === 'rotated') return { accessInput: result.accessInput, refreshToken: result.refreshToken };
    this.logger.warn({ event: REUSE_EVENT, outcome: 'denied', subjectId: result.subjectId });
    // After the unit of work settles: a revoke inside it could be rolled back by an adapter's failure.
    await this.opts.store.revokeRefreshFamily(result.familyId);
    throw new AuthRefreshReuseDetectedError();
  }

  private async rotateWithin(presented: string, tx?: AuthTransaction): Promise<RotationResult> {
    const tokenHash = hashToken(presented);
    const record = await this.opts.store.findRefreshByHash(tokenHash);
    if (record === null) throw new AuthInvalidTokenError();

    const now = this.opts.clock.now();
    if (record.revokedAt !== null) return this.reuse(record);
    // A consumed token is judged for reuse before expiry: a replay after expiry must revoke the family.
    if (record.usedAt !== null) return this.reissue(record, now, tx);
    if (record.expiresAt.getTime() <= now.getTime()) throw new AuthInvalidTokenError();

    const rotated = await this.consume(record, tx);
    if (rotated === null) {
      // Losing the compare-and-set means a concurrent request already consumed it; the grace decides.
      const current = await this.opts.store.findRefreshByHash(tokenHash);
      if (current === null) throw new AuthInvalidTokenError();
      return this.reissue(current, now, tx);
    }

    // The CAS cannot see a concurrent revoke, which would leave the new row live in a family the
    // caller believes destroyed. Re-read and revoke the family again before handing the token out.
    const after = await this.opts.store.findRefreshByHash(tokenHash);
    if (after !== null && after.revokedAt !== null) return this.reuse(after);
    return rotatedResult(rotated);
  }

  // `null` means the row was already spent by someone else; the caller applies the grace.
  private async consume(record: RefreshRecord, tx?: AuthTransaction): Promise<RotatedRefresh | null> {
    const store = this.opts.store;
    if (store.rotateRefresh !== undefined) {
      const { next, rotated } = this.buildNext(record);
      // `false` means a concurrent request spent the row and nothing was written; the grace decides.
      return (await store.rotateRefresh({ usedId: record.id, next }, tx)) ? rotated : null;
    }
    if (!(await store.markRefreshUsed(record.id, tx))) return null;
    return this.rotateInto(record, tx);
  }

  private async mint({ familyId, subjectId, scope, userAgent, ip }: MintInput, tx?: AuthTransaction): Promise<{
    token: string;
    expiresAt: Date;
  }> {
    const { next, rotated } = this.buildNext({ familyId, subjectId, scope });
    await this.opts.store.issueRefresh({ ...next, userAgent, ip }, tx);
    return { token: rotated.refreshToken, expiresAt: next.expiresAt };
  }

  private buildNext(record: Pick<RefreshRecord, 'familyId' | 'subjectId' | 'scope'>): {
    next: RefreshInput;
    rotated: RotatedRefresh;
  } {
    const token = randomBytes(REFRESH_BYTES).toString('base64url');
    const expiresAt = new Date(this.opts.clock.now().getTime() + this.opts.refreshTtlSeconds * 1000);
    return {
      next: {
        subjectId: record.subjectId,
        tokenHash: hashToken(token),
        familyId: record.familyId,
        expiresAt,
        // The rotation continues the family's scope; it must not force a new selection.
        scope: record.scope ?? undefined,
      },
      rotated: { accessInput: { familyId: record.familyId, subjectId: record.subjectId }, refreshToken: token },
    };
  }

  private async reissue(record: RefreshRecord, now: Date, tx?: AuthTransaction): Promise<RotationResult> {
    if (record.revokedAt !== null) return this.reuse(record);

    const usedAt = record.usedAt;
    const withinGrace =
      usedAt !== null && now.getTime() - usedAt.getTime() <= this.opts.reuseGraceSeconds * 1000;
    if (!withinGrace) return this.reuse(record);
    // Inside the grace but already expired: refuse rather than mint a successor for a dead row.
    if (record.expiresAt.getTime() <= now.getTime()) throw new AuthInvalidTokenError();

    const store = this.opts.store;
    if (store.rotateRefresh === undefined) return rotatedResult(await this.rotateInto(record, tx));
    // The row is already spent, so a `false` is expected here and wrote nothing: issue the successor.
    const { next, rotated } = this.buildNext(record);
    if (!(await store.rotateRefresh({ usedId: record.id, next }, tx))) await store.issueRefresh(next, tx);
    return rotatedResult(rotated);
  }

  private async rotateInto(record: Pick<RefreshRecord, 'familyId' | 'subjectId' | 'scope'>, tx?: AuthTransaction): Promise<RotatedRefresh> {
    // The plaintext is never stored, so even a within-grace re-issue mints a fresh token in the family.
    const { next, rotated } = this.buildNext(record);
    await this.opts.store.issueRefresh(next, tx);
    return rotated;
  }

  private reuse(record: RefreshRecord): RotationResult {
    return { kind: 'reuse', familyId: record.familyId, subjectId: record.subjectId };
  }
}
