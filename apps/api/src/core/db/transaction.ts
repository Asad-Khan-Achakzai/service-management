import mongoose, { type ClientSession } from 'mongoose';

/**
 * Run `fn` inside a MongoDB transaction with majority read/write concern. The driver's
 * `withTransaction` retries the whole callback on transient errors, so every conditional
 * filter inside `fn` is re-evaluated on retry (plan section 13). No external call (email,
 * storage, HTTP) belongs inside a transaction; schedule a job instead.
 */
export async function withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result: T;
    await session.withTransaction(
      async () => {
        result = await fn(session);
      },
      {
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary'
      }
    );
    // `result` is always assigned because withTransaction resolves only after the callback.
    return result!;
  } finally {
    await session.endSession();
  }
}
