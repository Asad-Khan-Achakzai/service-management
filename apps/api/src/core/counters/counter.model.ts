import { Schema, type Types } from 'mongoose';
import { globalModel } from '../db/tenant-plugin';

export interface CounterDoc {
  companyId: Types.ObjectId;
  name: string;
  seq: number;
}

const counterSchema = new Schema<CounterDoc>(
  {
    companyId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    seq: { type: Number, required: true, default: 0 }
  },
  { versionKey: false }
);

counterSchema.index({ companyId: 1, name: 1 }, { unique: true });

// Global model: counters are incremented OUTSIDE transactions on purpose, so they are
// not routed through the tenant plugin's context requirement (plan section 13).
export const Counter = globalModel<CounterDoc>('Counter', counterSchema);
