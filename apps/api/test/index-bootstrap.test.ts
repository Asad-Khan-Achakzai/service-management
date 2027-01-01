import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { applySchemaIndexes, planSchemaIndexes } from '../src/core/db/index-bootstrap';
import { Attachment } from '../src/core/files/attachment.model';
import { Company, User } from '../src/modules/access/models';
import { Employee } from '../src/modules/ops/models';

describe('schema index bootstrap', () => {
  it('creates missing unique indexes without dropping existing ones', async () => {
    const before = await planSchemaIndexes();
    expect(before.models).toBeGreaterThan(10);

    const after = await applySchemaIndexes();
    expect(after.missing).toEqual({});

    const userIndexes = await User.collection.indexes();
    expect(userIndexes.some(index => index.name === 'emailNormalized_1' && index.unique)).toBe(true);

    const companyIndexes = await Company.collection.indexes();
    expect(companyIndexes.some(index => index.unique && index.key?.slug === 1)).toBe(true);

    const employeeIndexes = await Employee.collection.indexes();
    expect(employeeIndexes.some(index => index.unique && index.key?.companyId === 1 && index.key?.code === 1)).toBe(true);

    const attachmentIndexes = await Attachment.collection.indexes();
    expect(attachmentIndexes.some(index => index.unique && index.key?.clientUploadId === 1)).toBe(true);

    const names = mongoose.modelNames();
    expect(names).toContain('Attachment');
    expect(names).toContain('NotificationPreference');
  });
});
