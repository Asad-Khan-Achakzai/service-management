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
  logger.info({ db: config.mongoDb }, 'mongo connected');
  return mongoose;
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}

export function isMongoConnected(): boolean {
  return mongoose.connection.readyState === 1;
}
