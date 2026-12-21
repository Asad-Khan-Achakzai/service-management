import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { runWithTenant } from '../src/core/db/tenant-context';
import { hashRequest, runIdempotent } from '../src/core/idempotency/idempotency';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.model';
import { AppError } from '../src/core/errors';
import { newCompanyId, userContext } from './helpers';

describe('idempotency (plan sections 13, 15)', () => {
  it('runs the effect once and replays the stored response', async () => {
    const company = newCompanyId();
    let calls = 0;
    const body = { a: 1 };
    const run = () =>
      runWithTenant(userContext(company), async () =>
        runIdempotent({ userId: 'u1', key: 'abc' }, hashRequest(body), async () => {
          calls++;
          return { statusCode: 201, body: { ok: true } };
        })
      );

    const first = await run();
    // withTransaction may retry the callback on transient errors; only the
    // second external call must be a pure replay (no additional effect).
    const callsAfterFirst = calls;
    const second = await run();

    expect(callsAfterFirst).toBeGreaterThanOrEqual(1);
    expect(calls).toBe(callsAfterFirst);
    expect(first.replayed).toBe(false);
    expect(first.statusCode).toBe(201);
    expect(second.replayed).toBe(true);
    expect(second.body).toEqual({ ok: true });
  });

  it('rejects reuse of a key with a different request body', async () => {
    const company = newCompanyId();
    await runWithTenant(userContext(company), async () =>
      runIdempotent({ userId: 'u1', key: 'dup' }, hashRequest({ a: 1 }), async () => ({ statusCode: 200, body: {} }))
    );

    await expect(
      runWithTenant(userContext(company), async () =>
        runIdempotent({ userId: 'u1', key: 'dup' }, hashRequest({ a: 2 }), async () => ({ statusCode: 200, body: {} }))
      )
    ).rejects.toBeInstanceOf(AppError);
  });

  it('lets one of two concurrent requests commit and replays the other', async () => {
    const company = newCompanyId();
    await IdempotencyKey.init();
    const effects = mongoose.connection.collection('idem_effects');
    const run = () =>
      runWithTenant(userContext(company), () =>
        runIdempotent({ userId: 'u1', key: 'race' }, hashRequest({ n: 1 }), async session => {
          await effects.insertOne({ companyId: company, n: 1 }, { session });
          return { statusCode: 201, body: { ok: true } };
        })
      );

    const [first, second] = await Promise.all([run(), run()]);
    expect(await effects.countDocuments({ companyId: company })).toBe(1);
    expect(first.body).toEqual({ ok: true });
    expect(second.body).toEqual({ ok: true });
    expect(first.replayed || second.replayed).toBe(true);
  });
});
