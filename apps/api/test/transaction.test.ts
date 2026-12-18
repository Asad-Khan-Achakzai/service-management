import { describe, expect, it } from 'vitest';
import { Schema, type Types } from 'mongoose';
import { tenantModel } from '../src/core/db/tenant-plugin';
import { runWithTenant } from '../src/core/db/tenant-context';
import { withTransaction } from '../src/core/db/transaction';
import { writeOutbox } from '../src/core/outbox/outbox';
import { OutboxEvent } from '../src/core/outbox/outbox.model';
import { writeAudit } from '../src/core/audit/audit';
import { AuditLog } from '../src/core/audit/audit.model';
import { newCompanyId, systemContext } from './helpers';

interface Thing {
  companyId: Types.ObjectId;
  name: string;
}

const Thing = tenantModel<Thing>('TestThing', new Schema({ name: String }));

describe('transaction + outbox + audit atomicity (plan section 13)', () => {
  it('rolls everything back on failure', async () => {
    const company = newCompanyId();
    await expect(
      runWithTenant(systemContext(company), async () =>
        withTransaction(async session => {
          await Thing.create([{ name: 'x' }], { session });
          await writeOutbox(session, [{ companyId: company, type: 'thing.created' }]);
          await writeAudit(session, { action: 'thing.create', entityType: 'thing' });
          throw new Error('boom');
        })
      )
    ).rejects.toThrow('boom');

    const things = await runWithTenant(systemContext(company), async () => Thing.find({}));
    expect(things).toHaveLength(0);
    expect(await OutboxEvent.countDocuments({ companyId: company })).toBe(0);
    expect(await AuditLog.countDocuments({ companyId: company })).toBe(0);
  });

  it('commits the document, outbox event and audit together', async () => {
    const company = newCompanyId();
    await runWithTenant(systemContext(company), async () =>
      withTransaction(async session => {
        await Thing.create([{ name: 'y' }], { session });
        await writeOutbox(session, [{ companyId: company, type: 'thing.created', entity: { type: 'thing', id: '1' } }]);
        await writeAudit(session, { action: 'thing.create', entityType: 'thing', entityId: '1' });
      })
    );

    const things = await runWithTenant(systemContext(company), async () => Thing.find({}));
    expect(things).toHaveLength(1);
    expect(await OutboxEvent.countDocuments({ companyId: company })).toBe(1);
    expect(await AuditLog.countDocuments({ companyId: company })).toBe(1);
  });
});
