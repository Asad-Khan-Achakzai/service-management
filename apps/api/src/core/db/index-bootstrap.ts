import mongoose, { type Model } from 'mongoose';
import './register-models';

export interface IndexBootstrapReport {
  models: number;
  missing: Record<string, string[]>;
}

const normalise = (key: Record<string, unknown>) => JSON.stringify(Object.entries(key));

async function missingIndexes(model: Model<unknown>): Promise<string[]> {
  let existing: Array<{ key: Record<string, unknown> }> = [];
  try {
    existing = (await model.collection.indexes()) as typeof existing;
  } catch (err) {
    if ((err as { code?: number }).code !== 26) throw err;
  }
  const have = new Set(existing.map(index => normalise(index.key)));
  return model.schema
    .indexes()
    .map(([key]) => key as Record<string, unknown>)
    .filter(key => !have.has(normalise(key)))
    .map(normalise);
}

/** Create schema indexes that are still missing. Never drops indexes. */
export async function planSchemaIndexes(): Promise<IndexBootstrapReport> {
  const missing: Record<string, string[]> = {};
  const names = mongoose.modelNames().sort();
  for (const name of names) {
    const model = mongoose.model(name) as Model<unknown>;
    const keys = await missingIndexes(model);
    if (keys.length) missing[model.collection.collectionName] = keys;
  }
  return { models: names.length, missing };
}

export async function applySchemaIndexes(): Promise<IndexBootstrapReport> {
  const names = mongoose.modelNames().sort();
  for (const name of names) {
    const model = mongoose.model(name) as Model<unknown>;
    await model.createIndexes();
  }
  return planSchemaIndexes();
}
