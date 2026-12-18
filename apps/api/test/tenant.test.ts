import { describe, expect, it } from 'vitest';
import { Schema, Types } from 'mongoose';
import { tenantModel } from '../src/core/db/tenant-plugin';
import { runWithTenant } from '../src/core/db/tenant-context';
import { AppError } from '../src/core/errors';
import { newCompanyId, systemContext } from './helpers';

interface Widget {
  companyId: Types.ObjectId;
  name: string;
}

const Widget = tenantModel<Widget>('TestWidget', new Schema({ name: String }, { timestamps: true }));

describe('tenant plugin (plan section 13)', () => {
  it('throws when a tenant query runs without a tenant context', async () => {
    await expect(Widget.find({})).rejects.toBeInstanceOf(AppError);
  });

  it('scopes reads and writes to the active company', async () => {
    const a = newCompanyId();
    const b = newCompanyId();
    await runWithTenant(systemContext(a), async () => {
      await Widget.create({ name: 'a1' });
    });
    await runWithTenant(systemContext(b), async () => {
      await Widget.create({ name: 'b1' });
    });

    const aDocs = await runWithTenant(systemContext(a), async () => Widget.find({}));
    expect(aDocs).toHaveLength(1);
    expect(aDocs[0]?.name).toBe('a1');
  });

  it('returns nothing for another tenant id (cross-tenant read)', async () => {
    const a = newCompanyId();
    const b = newCompanyId();
    const created = await runWithTenant(systemContext(a), async () => Widget.create({ name: 'secret' }));
    const found = await runWithTenant(systemContext(b), async () => Widget.findById(created._id));
    expect(found).toBeNull();
  });

  it('refuses an aggregation whose $lookup lacks a companyId condition', async () => {
    const a = newCompanyId();
    await expect(
      runWithTenant(systemContext(a), async () =>
        Widget.aggregate([
          { $lookup: { from: 'others', localField: 'x', foreignField: 'y', as: 'z' } }
        ])
      )
    ).rejects.toBeInstanceOf(AppError);
  });

  it('refuses to insert a document for a different company than the context', async () => {
    const a = newCompanyId();
    const b = newCompanyId();
    await expect(
      runWithTenant(systemContext(a), async () => {
        const doc = new Widget({ name: 'x', companyId: b });
        await doc.save();
      })
    ).rejects.toBeInstanceOf(AppError);
  });
});
