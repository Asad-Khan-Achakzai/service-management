import { describe, expect, it } from 'vitest';
import { runWithTenant } from '../src/core/db/tenant-context';
import { withTransaction } from '../src/core/db/transaction';
import { writeOutbox } from '../src/core/outbox/outbox';
import { OutboxEvent } from '../src/core/outbox/outbox.model';
import { drainOutbox, registerDurableConsumer } from '../src/core/outbox/relay';
import { newCompanyId, systemContext } from './helpers';

describe('outbox relay (plan section 16)', () => {
  it('delivers a committed event exactly once to a durable consumer', async () => {
    const company = newCompanyId();
    let calls = 0;
    registerDurableConsumer('test.event', async () => {
      calls++;
    });

    await runWithTenant(systemContext(company), async () =>
      withTransaction(async session => {
        await writeOutbox(session, [{ companyId: company, type: 'test.event', payload: { n: 1 } }]);
      })
    );

    const processed = await drainOutbox();
    expect(processed).toBe(1);
    expect(calls).toBe(1);

    const event = await OutboxEvent.findOne({ companyId: company });
    expect(event?.status).toBe('dispatched');

    // A second drain does nothing and does not call the consumer again.
    expect(await drainOutbox()).toBe(0);
    expect(calls).toBe(1);
  });
});
