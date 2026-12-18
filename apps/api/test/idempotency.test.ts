import { describe, expect, it } from 'vitest';
import { runWithTenant } from '../src/core/db/tenant-context';
import { hashRequest, runIdempotent } from '../src/core/idempotency/idempotency';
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
    const second = await run();

    expect(calls).toBe(1);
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
});
