import mongoose from 'mongoose';
import { config } from '../../config/env';
import { logger } from '../logger';

mongoose.set('strictQuery', true);

/** Connect the default mongoose connection. Tests connect their own in-memory replica set. */
export async function connectMongo(): Promise<typeof mongoose> {
  await mongoose.connect(config.mongoUri, {
    dbName: config.mongoDb,
    serverSelectionTimeoutMS: 10000,
    // Index changes are owned by the controlled identity migration, not API startup.
    autoIndex: false
  });
  const connectedDb = mongoose.connection.name;
  if (connectedDb !== config.mongoDb) {
    throw new Error(`Connected database ${connectedDb} does not match MONGODB_DB`);
  }
  logger.info({ db: connectedDb }, 'mongo connected');
  return mongoose;
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}

export function isMongoConnected(): boolean {
  return mongoose.connection.readyState === 1;
}
