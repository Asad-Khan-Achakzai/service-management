import type { Types } from 'mongoose';
import { toObjectId } from '../db/tenant-context';
import { Counter } from './counter.model';

/**
 * Allocate the next sequence for `(companyId, name)`. Deliberately NOT inside a
 * transaction: incrementing a counter inside every posting transaction would make all
 * of a company's postings contend on one document. A rolled-back transaction leaves a
 * numbering gap, which callers may log (plan section 13).
 */
export async function nextSeq(companyId: Types.ObjectId | string, name: string): Promise<number> {
  const doc = await Counter.findOneAndUpdate(
    { companyId: toObjectId(companyId), name },
    { $inc: { seq: 1 } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();
  return doc!.seq;
}

/** Format a reference like `SRV-000123`. */
export function formatReference(prefix: string, seq: number, pad = 6): string {
  return `${prefix}-${String(seq).padStart(pad, '0')}`;
}
