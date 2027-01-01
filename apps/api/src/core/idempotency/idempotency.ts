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
  produce: (session: ClientSession) => Promise<{ statusCode: number; body: T }>,
  options: { persistClientErrors?: boolean } = {}
): Promise<IdempotentResult<T>> {
  const companyId = getTenantContext()?.companyId ?? null;
  const filter = { companyId, userId: scope.userId, key: scope.key };

  const existing = await IdempotencyKey.findOne(filter).lean();
  if (existing) {
    return replayOrReject(existing, requestHash);
  }

  try {
    return await withTransaction(async session => {
      // Re-check inside the txn: covers races and driver retries of withTransaction
      // where a prior attempt may already have written the key.
      const inside = await IdempotencyKey.findOne(filter).session(session).lean();
      if (inside) {
        return replayOrReject(inside, requestHash);
      }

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
        return replayOrReject(stored, requestHash);
      }
    }
    if (options.persistClientErrors && err instanceof AppError && err.status < 500) {
      try {
        await IdempotencyKey.create({
          ...filter,
          requestHash,
          statusCode: err.status,
          response: { error: { code: err.code, message: err.message, details: err.details } },
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + DEFAULT_TTL_MS)
        });
      } catch (storeErr) {
        if (isDuplicateKeyError(storeErr)) {
          const stored = await IdempotencyKey.findOne(filter).lean();
          if (stored) return replayOrReject(stored, requestHash);
        }
        throw storeErr;
      }
    }
    throw err;
  }
}

function replayOrReject<T>(
  stored: { requestHash: string; statusCode: number; response: unknown },
  requestHash: string
): IdempotentResult<T> {
  if (stored.requestHash !== requestHash) {
    throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
  }
  return { replayed: true, statusCode: stored.statusCode, body: stored.response as T };
}
