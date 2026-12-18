import { createHash } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { AppError, isDuplicateKeyError } from '../errors';
import { getTenantContext } from '../db/tenant-context';
import { withTransaction } from '../db/transaction';
import { IdempotencyKey } from './idempotency.model';

export interface IdempotencyScope {
  userId: string;
  key: string;
}

export interface IdempotentResult<T> {
  replayed: boolean;
  statusCode: number;
  body: T;
}

export function hashRequest(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input ?? null)).digest('hex');
}

const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (plan section 13)

/**
 * Run an effect once per `(companyId, userId, key)`. The idempotency record is written in
 * the SAME transaction as the effect, so a concurrent duplicate loses on the unique index
 * and reads the stored response instead of acting twice (plan sections 13, 15).
 *
 * `produce` performs the effect (including its outbox writes and audit) using the session.
 */
export async function runIdempotent<T>(
  scope: IdempotencyScope,
  requestHash: string,
  produce: (session: ClientSession) => Promise<{ statusCode: number; body: T }>
): Promise<IdempotentResult<T>> {
  const companyId = getTenantContext()?.companyId ?? null;
  const filter = { companyId, userId: scope.userId, key: scope.key };

  const existing = await IdempotencyKey.findOne(filter).lean();
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
    }
    return { replayed: true, statusCode: existing.statusCode, body: existing.response as T };
  }

  try {
    return await withTransaction(async session => {
      const { statusCode, body } = await produce(session);
      await IdempotencyKey.create(
        [
          {
            ...filter,
            requestHash,
            statusCode,
            response: body,
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + DEFAULT_TTL_MS)
          }
        ] as any,
        { session }
      );
      return { replayed: false, statusCode, body };
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const stored = await IdempotencyKey.findOne(filter).lean();
      if (stored) {
        if (stored.requestHash !== requestHash) {
          throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
        }
        return { replayed: true, statusCode: stored.statusCode, body: stored.response as T };
      }
    }
    throw err;
  }
}
