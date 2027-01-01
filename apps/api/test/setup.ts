import { afterAll, afterEach, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { resetRateLimits } from '../src/core/auth/http';
import { ensureJobIndexes } from '../src/core/queue/work-queue';

let replset: MongoMemoryReplSet;

beforeAll(async () => {
  // A single-node replica set: transactions and change streams require one.
  replset = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replset.getUri(), { dbName: 'test' });
  // Job.init() builds indexes. Awaiting it here keeps that work outside later transactions.
  await ensureJobIndexes();
}, 120000);

afterEach(async () => {
  resetRateLimits();
  const db = mongoose.connection.db;
  if (!db) return;
  const collections = await db.collections();
  await Promise.all(collections.map(c => c.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (replset) await replset.stop();
});
